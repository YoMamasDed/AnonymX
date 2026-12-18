//! Preferenze del dispositivo (localStorage) e utilità casuali.
//! Qui stanno solo impostazioni, mai segreti in chiaro: l'archivio dell'account
//! è cifrato (vedi `vault.rs`).

use crate::dom::win;

pub fn get(key: &str) -> Option<String> {
    let storage = win().local_storage().ok().flatten()?;
    storage.get_item(key).ok().flatten()
}

pub fn set(key: &str, value: &str) {
    if let Some(storage) = win().local_storage().ok().flatten() {
        let _ = storage.set_item(key, value);
    }
}

pub fn remove(key: &str) {
    if let Some(storage) = win().local_storage().ok().flatten() {
        let _ = storage.remove_item(key);
    }
}

pub fn now_ms() -> f64 {
    js_sys::Date::now()
}

/// Byte casuali dal CSPRNG del browser (crypto.getRandomValues).
pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    if let Ok(crypto) = win().crypto() {
        let _ = crypto.get_random_values_with_u8_array(&mut buf);
    }
    buf
}

/// Intero casuale in [0, max) senza modulo distorto (rigetto dei valori oltre il limite).
pub fn random_below(max: u32) -> u32 {
    if max == 0 {
        return 0;
    }
    let limit = (u32::MAX / max) * max;
    loop {
        let b = random_bytes(4);
        let v = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
        if v < limit {
            return v % max;
        }
    }
}

