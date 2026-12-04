//! Keys and logins for the optional AI service, kept on this device only.
//!
//! On Windows they are encrypted for the signed-in user with DPAPI, as the
//! Python server did. On Android they stay in the app's private storage,
//! which other apps cannot read.

use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
  if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_') {
    return Err("Not a secret name.".into());
  }
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("private");
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join(format!("{name}.secret")))
}

#[cfg(windows)]
mod sealed {
  use windows_sys::Win32::Foundation::LocalFree;
  use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
  };

  fn run(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // SAFETY: input points at `data` for the call; DPAPI allocates output, freed below.
    let ok = unsafe {
      if protect {
        CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
      } else {
        CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
      }
    };
    if ok == 0 {
      return Err("Windows could not protect the AI credentials.".into());
    }
    // SAFETY: DPAPI returned cbData bytes at pbData.
    let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe { LocalFree(output.pbData as _) };
    Ok(bytes)
  }

  pub fn seal(data: &[u8]) -> Result<Vec<u8>, String> {
    run(data, true)
  }
  pub fn open(data: &[u8]) -> Result<Vec<u8>, String> {
    run(data, false)
  }
}

#[cfg(not(windows))]
mod sealed {
  pub fn seal(data: &[u8]) -> Result<Vec<u8>, String> {
    Ok(data.to_vec())
  }
  pub fn open(data: &[u8]) -> Result<Vec<u8>, String> {
    Ok(data.to_vec())
  }
}

#[tauri::command]
pub fn secret_get(app: AppHandle, name: String) -> Result<Option<String>, String> {
  match fs::read(path(&app, &name)?) {
    Ok(bytes) => {
      let plain = sealed::open(&bytes)?;
      Ok(Some(String::from_utf8(plain).map_err(|_| "The saved AI credentials are unreadable.".to_string())?))
    }
    Err(_) => Ok(None),
  }
}

#[tauri::command]
pub fn secret_set(app: AppHandle, name: String, value: String) -> Result<(), String> {
  let target = path(&app, &name)?;
  let partial = target.with_extension("part");
  fs::write(&partial, sealed::seal(value.as_bytes())?).map_err(|e| e.to_string())?;
  fs::rename(&partial, &target).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn secret_delete(app: AppHandle, name: String) -> Result<(), String> {
  let target = path(&app, &name)?;
  if target.exists() {
    fs::remove_file(target).map_err(|e| e.to_string())?;
  }
  Ok(())
}
