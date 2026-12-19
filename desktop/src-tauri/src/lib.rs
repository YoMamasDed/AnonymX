#[cfg(desktop)]
use std::time::Duration;

#[cfg(desktop)]
use tauri::AppHandle;
#[cfg(desktop)]
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;

#[cfg(desktop)]
const STARTUP_DELAY: Duration = Duration::from_secs(12);
#[cfg(desktop)]
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 3600);

#[cfg(desktop)]
async fn check_and_install(app: &AppHandle) -> Result<bool, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(false);
    };
    let message = format!(
        "È disponibile AnonymX {} (hai la {}).\n\nL'aggiornamento si scarica e si installa da solo, poi l'app si riavvia e la sessione si chiude. Un account ospite perde contatti e messaggi: potrai rientrare solo con il token.",
        update.version, update.current_version
    );
    let accepted = app
        .dialog()
        .message(message)
        .title("Aggiornamento di AnonymX")
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Aggiorna e riavvia".to_string(),
            "Più tardi".to_string(),
        ))
        .blocking_show();
    if !accepted {
        return Ok(true);
    }
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        app.restart()
    }
}

#[cfg(desktop)]
fn start_update_loop(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(STARTUP_DELAY);
        loop {
            match tauri::async_runtime::block_on(check_and_install(&app)) {
                Ok(true) => break,
                _ => std::thread::sleep(CHECK_INTERVAL),
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build());

    #[cfg(desktop)]
    let builder = builder.setup(|app| {
        start_update_loop(app.handle().clone());
        Ok(())
    });

    builder
        .run(tauri::generate_context!())
        .expect("avvio di AnonymX non riuscito");
}
