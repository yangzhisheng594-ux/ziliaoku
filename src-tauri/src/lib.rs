use tauri::Manager;
#[cfg(target_os = "windows")]
use tauri_plugin_shell::process::CommandChild;

#[cfg(target_os = "windows")]
struct AsrChild(std::sync::Mutex<Option<CommandChild>>);

#[tauri::command]
fn rain_import_supported() -> bool {
  cfg!(target_os = "windows")
}

/// 把已复制到应用缓存的文件流式移入资料库目录，全程不经过 JS，避免大文件卡死。
#[tauri::command]
fn import_cached_file(app: tauri::AppHandle, id: String, source_path: String) -> Result<String, String> {
  if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
    return Err("invalid document id".to_string())
  }
  let directory = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("documents");
  std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
  let target = directory.join(format!("{id}.bin"));
  std::fs::copy(&source_path, &target).map_err(|e| format!("写入资料库失败：{e}"))?;
  Ok(format!("documents/{id}.bin"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_shell::init())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(
      tauri_plugin_sql::Builder::default()
        .add_migrations(
          "sqlite:ziliaoku.db",
          vec![
            tauri_plugin_sql::Migration {
              version: 1,
              description: "create_documents",
              sql: "CREATE TABLE documents (id TEXT PRIMARY KEY, name TEXT NOT NULL, extension TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL UNIQUE, imported_at INTEGER NOT NULL, last_read_at INTEGER, progress REAL NOT NULL DEFAULT 0, course TEXT NOT NULL DEFAULT '', blob_path TEXT NOT NULL, deleted_at INTEGER);",
              kind: tauri_plugin_sql::MigrationKind::Up,
            },
            tauri_plugin_sql::Migration { version: 2, description: "create_shelves", sql: "CREATE TABLE shelves (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 3, description: "create_shelf_documents", sql: "CREATE TABLE shelf_documents (shelf_id TEXT NOT NULL REFERENCES shelves(id) ON DELETE CASCADE, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, sort_order INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (shelf_id, document_id));", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 4, description: "create_courses", sql: "CREATE TABLE courses (id TEXT PRIMARY KEY, name TEXT NOT NULL, teacher TEXT, semester TEXT, school TEXT, source TEXT);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 5, description: "create_notes", sql: "CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', document_id TEXT REFERENCES documents(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 6, description: "create_annotations", sql: "CREATE TABLE annotations (id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, page INTEGER NOT NULL DEFAULT 0, type TEXT NOT NULL, text_anchor TEXT, content TEXT NOT NULL DEFAULT '', color TEXT, created_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 7, description: "create_reading_progress", sql: "CREATE TABLE reading_progress (document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE, current_page INTEGER NOT NULL DEFAULT 0, percent REAL NOT NULL DEFAULT 0, read_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 8, description: "create_mindmaps", sql: "CREATE TABLE mindmaps (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 9, description: "create_mindmap_nodes", sql: "CREATE TABLE mindmap_nodes (id TEXT PRIMARY KEY, mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE, parent_id TEXT REFERENCES mindmap_nodes(id) ON DELETE CASCADE, content TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, document_id TEXT REFERENCES documents(id) ON DELETE SET NULL, page INTEGER, note TEXT);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 10, description: "create_download_tasks", sql: "CREATE TABLE download_tasks (id TEXT PRIMARY KEY, course_id TEXT REFERENCES courses(id) ON DELETE SET NULL, classroom_id TEXT, file_name TEXT NOT NULL, status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL);", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 11, description: "add_document_cover_path", sql: "ALTER TABLE documents ADD COLUMN cover_path TEXT;", kind: tauri_plugin_sql::MigrationKind::Up },
            tauri_plugin_sql::Migration { version: 12, description: "add_document_star_and_pin", sql: "ALTER TABLE documents ADD COLUMN starred_at INTEGER; ALTER TABLE documents ADD COLUMN pinned_at INTEGER;", kind: tauri_plugin_sql::MigrationKind::Up },
          ],
        )
        .build(),
    )
    .invoke_handler(tauri::generate_handler![rain_import_supported, import_cached_file])
    .setup(|app| {
      #[cfg(target_os = "windows")]
      {
        use tauri_plugin_shell::ShellExt;
        let (mut events, child) = app
          .handle()
          .shell()
          .sidecar("yuketang-connector")?
          .args(["serve"])
          .spawn()?;
        app.manage(std::sync::Mutex::<Option<CommandChild>>::new(Some(child)));
        tauri::async_runtime::spawn(async move {
            while events.recv().await.is_some() {}
        });

        // 本地语音引擎 sidecar：失败不影响主应用（前端会显示「引擎未就绪」）
        let asr = app
            .handle()
            .shell()
            .sidecar("asr-connector")
            .and_then(|command| command.spawn());
        match asr {
            Ok((mut events, child)) => {
                app.manage(AsrChild(std::sync::Mutex::new(Some(child))));
                tauri::async_runtime::spawn(async move {
                    while events.recv().await.is_some() {}
                });
            }
            Err(error) => eprintln!("[asr-connector] 启动失败：{error}"),
        }
      }
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("failed to build Tauri application")
    .run(|app_handle: &tauri::AppHandle, event: tauri::RunEvent| {
      #[cfg(target_os = "windows")]
      if matches!(event, tauri::RunEvent::Exit) {
        if let Some(child) = app_handle.try_state::<std::sync::Mutex<Option<CommandChild>>>() {
          if let Ok(mut process) = child.lock() {
            if let Some(process) = process.take() {
              let _ = process.kill();
            }
          }
        }
        // 本地语音引擎随主应用退出
        if let Some(asr) = app_handle.try_state::<AsrChild>() {
          if let Ok(mut process) = asr.0.lock() {
            if let Some(process) = process.take() {
              let _ = process.kill();
            }
          }
        }
      }
    });
}
