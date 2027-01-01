mod originals;
mod secrets;
mod sync;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_opener::init())
    .manage(sync::SyncHost::default())
    .invoke_handler(tauri::generate_handler![sync::sync_host_start, sync::sync_host_stop, sync::sync_reply, secrets::secret_get, secrets::secret_set, secrets::secret_delete, originals::recycle_book_file])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running Chessleaf");
}
