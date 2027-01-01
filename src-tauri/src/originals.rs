//! Moving the file a book was opened from to the Recycle Bin.

use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io;
use std::path::Path;
use tauri::{AppHandle, Manager};

/// Recycle `path` if it is the same file as the library's book `book_id`
/// (the first 20 hex digits of its SHA-256). False when there is no file there.
#[tauri::command(async)]
pub fn recycle_book_file(app: AppHandle, book_id: String, path: String) -> Result<bool, String> {
  let path = Path::new(&path);
  if !path.is_absolute() || !path.is_file() {
    return Ok(false);
  }
  let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
  if book_id.len() != 20 || !book_id.bytes().all(|b| b.is_ascii_hexdigit()) || !data.join("books").join(&book_id).join("book.json").is_file() {
    return Err("This book is not in the library.".into());
  }
  let inside = |folder: &Path| Some(fs::canonicalize(path).ok()?.starts_with(fs::canonicalize(folder).ok()?));
  if inside(&data) != Some(false) {
    return Err("That is Chessleaf's own copy. Choose the file you opened the book from.".into());
  }
  if hash(path).map_err(|_| "The file could not be read, so it was not deleted.")?[..20] != book_id {
    return Err("That is a different file, so nothing was deleted.".into());
  }
  recycle(path)?;
  Ok(true)
}

fn hash(path: &Path) -> io::Result<String> {
  let mut hasher = Sha256::new();
  io::copy(&mut File::open(path)?, &mut hasher)?;
  Ok(format!("{:x}", hasher.finalize()))
}

#[cfg(windows)]
fn recycle(path: &Path) -> Result<(), String> {
  use std::os::windows::ffi::OsStrExt;
  use windows_sys::Win32::UI::Shell::{
    FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, SHFILEOPSTRUCTW, SHFileOperationW,
  };
  // The list of files ends with an empty one.
  let from: Vec<u16> = path.as_os_str().encode_wide().chain([0, 0]).collect();
  let mut operation = SHFILEOPSTRUCTW {
    hwnd: std::ptr::null_mut(),
    wFunc: FO_DELETE,
    pFrom: from.as_ptr(),
    pTo: std::ptr::null(),
    // Windows still asks when the file is too big for the bin or its drive has none.
    fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING) as u16,
    fAnyOperationsAborted: 0,
    hNameMappings: std::ptr::null_mut(),
    lpszProgressTitle: std::ptr::null(),
  };
  // SAFETY: `operation` and the double-terminated path it points to outlive the call.
  let failed = unsafe { SHFileOperationW(&mut operation) } != 0;
  if failed || operation.fAnyOperationsAborted != 0 || path.exists() {
    return Err("Windows did not delete the file. It may be open in another program.".into());
  }
  Ok(())
}

#[cfg(not(windows))]
fn recycle(_path: &Path) -> Result<(), String> {
  Err("This device cannot delete the file from here.".into())
}

#[cfg(all(test, windows))]
mod tests {
  use super::*;

  #[test]
  fn a_file_is_hashed_and_recycled() {
    let path = std::env::temp_dir().join(format!("chessleaf recycle [test] {}.pdf", std::process::id()));
    fs::write(&path, b"abc").unwrap();
    assert!(hash(&path).unwrap().starts_with("ba7816bf8f01cfea4141"));
    recycle(&path).unwrap();
    assert!(!path.exists());
  }
}
