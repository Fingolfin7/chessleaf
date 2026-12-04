//! The computer's side of library sync: a small HTTP endpoint on the local
//! network that the phone reaches with a pairing code.
//!
//! Book files and pictures stream straight from and to the library folder.
//! Everything else (comparing libraries and taking records) is answered by
//! the app's own library code, which this hands each request to.

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::UdpSocket;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tiny_http::{Header, Method, Request, Response, Server};

const MAX_BOOK: u64 = 300 * 1024 * 1024;
const MAX_JSON: u64 = 64 * 1024 * 1024;

type Waiting = Arc<Mutex<HashMap<u64, mpsc::Sender<(u16, String)>>>>;

#[derive(Default)]
pub struct SyncHost {
  server: Mutex<Option<Arc<Server>>>,
  waiting: Waiting,
  next: Arc<AtomicU64>,
}

#[derive(serde::Serialize)]
pub struct HostInfo {
  address: String,
  port: u16,
}

#[derive(Clone, serde::Serialize)]
struct Forwarded {
  id: u64,
  op: String,
  body: String,
}

/// This computer's address on the local network, as the phone should type it.
fn local_address() -> String {
  // Connecting a UDP socket sends nothing; it only picks the outgoing interface.
  UdpSocket::bind("0.0.0.0:0")
    .and_then(|socket| {
      socket.connect("192.0.2.1:9")?;
      socket.local_addr()
    })
    .map(|address| address.ip().to_string())
    .unwrap_or_else(|_| "127.0.0.1".into())
}

/// A library file the phone may fetch or send: a book or a diagram picture.
fn library_file(path: &str) -> Option<(String, bool)> {
  let parts: Vec<&str> = path.split('/').collect();
  let hex = |s: &str| s.len() == 20 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
  match parts.as_slice() {
    ["books", id, name] if hex(id) && matches!(*name, "source.pdf" | "source.epub" | "source.mobi") => Some((id.to_string(), true)),
    ["books", id, "assets", name]
      if hex(id)
        && name.ends_with(".png")
        && name.len() > 4
        && name[..name.len() - 4].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') =>
    {
      Some((id.to_string(), false))
    }
    _ => None,
  }
}

fn decode(value: &str) -> String {
  let bytes = value.as_bytes();
  let digit = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
  let mut out = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' && i + 2 < bytes.len() {
      if let (Some(high), Some(low)) = (digit(bytes[i + 1]), digit(bytes[i + 2])) {
        out.push(high * 16 + low);
        i += 3;
        continue;
      }
    }
    out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
    i += 1;
  }
  String::from_utf8_lossy(&out).into_owned()
}

fn header(name: &str, value: &str) -> Header {
  Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("valid header")
}

fn cors<R: Read>(response: Response<R>) -> Response<R> {
  response
    .with_header(header("Access-Control-Allow-Origin", "*"))
    .with_header(header("Access-Control-Allow-Headers", "Authorization, Content-Type"))
    .with_header(header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS"))
}

fn reply(request: Request, status: u16, body: String) {
  let response = Response::from_string(body).with_status_code(status).with_header(header("Content-Type", "application/json"));
  let _ = request.respond(cors(response));
}

fn detail(request: Request, status: u16, message: &str) {
  reply(request, status, serde_json::json!({ "detail": message }).to_string());
}

struct Context {
  app: AppHandle,
  token: String,
  root: PathBuf,
  waiting: Waiting,
  next: Arc<AtomicU64>,
}

fn handle(context: &Context, mut request: Request) {
  if request.method() == &Method::Options {
    let _ = request.respond(cors(Response::empty(204)));
    return;
  }
  let authorised = request
    .headers()
    .iter()
    .any(|h| h.field.equiv("Authorization") && h.value.as_str() == format!("Bearer {}", context.token));
  if !authorised {
    return detail(request, 401, "This pairing code is not right. Check it in Settings on the computer.");
  }
  let url = request.url().to_string();
  let (path, query) = url.split_once('?').unwrap_or((&url, ""));
  let param = |name: &str| query.split('&').find_map(|pair| pair.strip_prefix(&format!("{name}=")).map(decode));
  match (request.method().clone(), path) {
    (Method::Get, "/sync/hello") => reply(request, 200, serde_json::json!({ "app": "Chessleaf" }).to_string()),
    (Method::Get, "/sync/file") => {
      let Some(file) = param("path").filter(|p| library_file(p).is_some()) else {
        return detail(request, 400, "Not a library file.");
      };
      match fs::File::open(context.root.join(&file)) {
        Ok(handle) => {
          let response = Response::from_file(handle).with_header(header("Content-Type", "application/octet-stream"));
          let _ = request.respond(cors(response));
        }
        Err(_) => detail(request, 404, "That file is not on this computer."),
      }
    }
    (Method::Put, "/sync/file") => {
      let Some(file) = param("path") else { return detail(request, 400, "Not a library file.") };
      let Some((id, is_book)) = library_file(&file) else { return detail(request, 400, "Not a library file.") };
      let target = context.root.join(&file);
      let partial = target.with_extension("part");
      let result = (|| -> Result<(), String> {
        fs::create_dir_all(target.parent().unwrap()).map_err(|e| e.to_string())?;
        let mut out = fs::File::create(&partial).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut reader = request.as_reader().take(MAX_BOOK + 1);
        let mut buffer = vec![0u8; 1 << 16];
        let (mut total, mut first) = (0u64, Vec::new());
        loop {
          let n = reader.read(&mut buffer).map_err(|e| e.to_string())?;
          if n == 0 {
            break;
          }
          if first.len() < 4 {
            first.extend_from_slice(&buffer[..n.min(4 - first.len())]);
          }
          hasher.update(&buffer[..n]);
          out.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
          total += n as u64;
        }
        out.sync_all().map_err(|e| e.to_string())?;
        drop(out);
        if total > MAX_BOOK {
          return Err("Choose a book smaller than 300 MB.".into());
        }
        let hash: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if is_book && hash[..20] != id {
          return Err("The book arrived damaged. Sync again.".into());
        }
        if !is_book && first != [0x89, b'P', b'N', b'G'] {
          return Err("A picture arrived damaged. Sync again.".into());
        }
        fs::rename(&partial, &target).map_err(|e| e.to_string())
      })();
      match result {
        Ok(()) => reply(request, 200, "{}".into()),
        Err(message) => {
          let _ = fs::remove_file(&partial);
          detail(request, 400, &message)
        }
      }
    }
    (Method::Post, op @ ("/sync/manifest" | "/sync/records" | "/sync/apply")) => {
      let op = op.trim_start_matches("/sync/").to_string();
      let mut body = String::new();
      if request.as_reader().take(MAX_JSON).read_to_string(&mut body).is_err() {
        return detail(request, 400, "The request could not be read.");
      }
      let id = context.next.fetch_add(1, Ordering::SeqCst);
      let (send, receive) = mpsc::channel();
      context.waiting.lock().unwrap().insert(id, send);
      if context.app.emit("sync-request", Forwarded { id, op, body }).is_err() {
        context.waiting.lock().unwrap().remove(&id);
        return detail(request, 503, "Chessleaf is not ready on the computer.");
      }
      match receive.recv_timeout(Duration::from_secs(300)) {
        Ok((status, body)) => reply(request, status, body),
        Err(_) => {
          context.waiting.lock().unwrap().remove(&id);
          detail(request, 504, "The computer took too long to answer. Sync again.")
        }
      }
    }
    _ => detail(request, 404, "Not found"),
  }
}

#[tauri::command]
pub fn sync_host_start(app: AppHandle, host: State<SyncHost>, token: String, port: u16) -> Result<HostInfo, String> {
  if token.len() < 8 {
    return Err("The pairing code is too short.".into());
  }
  sync_host_stop(host.clone());
  let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
  let server = Arc::new(
    Server::http(("0.0.0.0", port))
      .or_else(|_| Server::http(("0.0.0.0", 0)))
      .map_err(|e| format!("Could not open the sync port: {e}"))?,
  );
  let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(port);
  let context = Arc::new(Context { app, token, root, waiting: host.waiting.clone(), next: host.next.clone() });
  let listening = server.clone();
  thread::spawn(move || {
    for request in listening.incoming_requests() {
      let context = context.clone();
      thread::spawn(move || handle(&context, request));
    }
  });
  *host.server.lock().unwrap() = Some(server);
  Ok(HostInfo { address: local_address(), port })
}

#[tauri::command]
pub fn sync_host_stop(host: State<SyncHost>) {
  if let Some(server) = host.server.lock().unwrap().take() {
    server.unblock();
  }
}

#[tauri::command]
pub fn sync_reply(host: State<SyncHost>, id: u64, status: u16, body: String) {
  if let Some(send) = host.waiting.lock().unwrap().remove(&id) {
    let _ = send.send((status, body));
  }
}
