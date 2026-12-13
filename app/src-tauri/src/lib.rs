mod journal;
mod screenshot;
mod state;

use std::sync::Arc;
use std::collections::HashMap;
use tauri::{Emitter, Manager, State};
use backtest_core::{DatasetInfo, Store};

type Shared = Arc<Store>;

/// Read + parse a CSV on a blocking thread so the UI never stalls.
#[tauri::command]
async fn load_csv(
    path: String,
    store: State<'_, Shared>,
    app: tauri::AppHandle,
) -> Result<DatasetInfo, String> {
    let store = store.inner().clone();
    let info = tauri::async_runtime::spawn_blocking(move || store.load_file(&path))
        .await
        .map_err(|e| e.to_string())??;
    // every window (e.g. the second charts window) refreshes its dataset dropdowns
    let _ = app.emit("datasets-changed", ());
    Ok(info)
}

/// Raw bars in the binary wire format (arrives in JS as an ArrayBuffer).
#[tauri::command]
async fn get_bars(
    dataset_id: String,
    tf: String,
    store: State<'_, Shared>,
) -> Result<tauri::ipc::Response, String> {
    let store = store.inner().clone();
    let bytes =
        tauri::async_runtime::spawn_blocking(move || store.get_bars_bytes(&dataset_id, &tf))
            .await
            .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes.as_ref().clone()))
}

#[tauri::command]
fn list_datasets(store: State<'_, Shared>) -> Vec<DatasetInfo> {
    store.list()
}

#[tauri::command]
fn close_dataset(dataset_id: String, store: State<'_, Shared>, app: tauri::AppHandle) {
    store.close(&dataset_id);
    let _ = app.emit("datasets-changed", ());
}

fn state_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// All persisted UI state as a JSON object (key -> string); "{}" if none.
#[tauri::command]
async fn state_load(app: tauri::AppHandle) -> Result<String, String> {
    let dir = state_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || state::load_from(&dir))
        .await
        .map_err(|e| e.to_string())
}

/// Atomically persist the UI state (JSON object of key -> string).
#[tauri::command]
async fn state_save(json: String, app: tauri::AppHandle) -> Result<(), String> {
    let dir = state_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || state::save_to(&dir, &json))
        .await
        .map_err(|e| e.to_string())?
}

/// Merge changed keys into the persisted state (`set`: key -> value, `remove`: keys to delete). Used by every
/// window, so two windows never overwrite each other's keys (the merge is serialized in Rust).
#[tauri::command]
async fn state_patch(
    set: HashMap<String, String>,
    remove: Vec<String>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let dir = state_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || state::patch_in(&dir, &set, &remove))
        .await
        .map_err(|e| e.to_string())?
}

/// Save a screenshot PNG (base64) into `folder` (default `<Pictures>/Backtest`) under a unique name; returns the full path.
#[tauri::command]
async fn save_screenshot(folder: String, name: String, png: String, app: tauri::AppHandle) -> Result<String, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(png.trim()).map_err(|e| e.to_string())?;
    let dir = if folder.trim().is_empty() {
        let base = app.path().picture_dir().or_else(|_| app.path().home_dir()).map_err(|e| e.to_string())?;
        base.join("Backtest")
    } else {
        std::path::PathBuf::from(folder.trim())
    };
    tauri::async_runtime::spawn_blocking(move || screenshot::save(&dir, &name, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

/// The trade journal as JSON text (`{"v":1,"trades":[...]}`).
#[tauri::command]
async fn journal_load(app: tauri::AppHandle) -> Result<String, String> {
    let dir = state_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || journal::load_from(&dir))
        .await
        .map_err(|e| e.to_string())
}

/// Atomically replace the trade journal.
#[tauri::command]
async fn journal_save(json: String, app: tauri::AppHandle) -> Result<(), String> {
    let dir = state_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || journal::save_to(&dir, &json))
        .await
        .map_err(|e| e.to_string())?
}

/// Write CSV text to a path picked in the save dialog.
#[tauri::command]
async fn journal_export_file(path: String, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || journal::write_text(std::path::Path::new(&path), &text))
        .await
        .map_err(|e| e.to_string())?
}

/// Read a CSV picked in the open dialog.
#[tauri::command]
async fn journal_import_file(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || journal::read_text(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage::<Shared>(Arc::new(Store::new()))
        .invoke_handler(tauri::generate_handler![
            load_csv,
            get_bars,
            list_datasets,
            close_dataset,
            state_load,
            state_save,
            state_patch,
            save_screenshot,
            journal_load,
            journal_save,
            journal_export_file,
            journal_import_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running Backtest");
}
