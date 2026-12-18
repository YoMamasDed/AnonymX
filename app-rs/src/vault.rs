//! Archivio locale cifrato dell'account (primo traguardo del porting Rust).
//!
//! Gerarchia delle chiavi, come nell'app TypeScript:
//!   password --Argon2id(sale, m=64 MiB, t=3, p=1)--> KEK (256 bit)
//!   KEK --AES-256-GCM(nonce casuale, AAD = intestazione)--> payload JSON dell'account
//!
//! Nel browser restano in chiaro solo: nome utente (per trovare il record),
//! parametri Argon2, sale, nonce e ciphertext. Password sbagliata e utente
//! inesistente danno lo stesso errore. Non esiste recupero della password.
//!
//! LIMITI ONESTI: in questa tappa il payload contiene solo i dati base
//! dell'account (nome utente, nome visualizzato, data di creazione). Contatti,
//! messaggi e chiavi Signal arriveranno con il porting del motore.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store;

const KEY_PREFIX: &str = "ax.rs.vault.";
const M_COST: u32 = 64 * 1024;
const T_COST: u32 = 3;
const P_COST: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    /// Utente inesistente oppure password sbagliata (stesso errore, per non rivelare quali utenti esistono).
    Auth,
    /// Esiste già un account con questo nome su questo dispositivo.
    Exists,
    /// Dati salvati danneggiati o manomessi.
    Corrupt,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountData {
    pub username: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(rename = "createdAt")]
    pub created_at: f64,
}

fn record_key(username: &str) -> String {
    format!("{KEY_PREFIX}{}", username.trim().to_lowercase())
}

pub fn exists(username: &str) -> bool {
    store::get(&record_key(username)).is_some()
}

fn derive_key(password: &str, salt: &[u8], m: u32, t: u32, p: u32) -> Result<[u8; 32], VaultError> {
    let params = Params::new(m, t, p, Some(32)).map_err(|_| VaultError::Corrupt)?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|_| VaultError::Corrupt)?;
    Ok(key)
}

fn aad_for(m: u32, t: u32, p: u32, username: &str) -> String {
    format!("anonymx-vault-v1|{m}|{t}|{p}|{}", username.trim().to_lowercase())
}

fn persist(data: &AccountData, password: &str) -> Result<(), VaultError> {
    let salt = store::random_bytes(16);
    let nonce = store::random_bytes(12);
    let mut key = derive_key(password, &salt, M_COST, T_COST, P_COST)?;
    let plaintext = serde_json::to_vec(data).map_err(|_| VaultError::Corrupt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| VaultError::Corrupt)?;
    let aad = aad_for(M_COST, T_COST, P_COST, &data.username);
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &plaintext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| VaultError::Corrupt)?;
    for b in key.iter_mut() {
        *b = 0;
    }
    let record = serde_json::json!({
        "v": 1,
        "kdf": "argon2id",
        "m": M_COST,
        "t": T_COST,
        "p": P_COST,
        "salt": B64.encode(&salt),
        "nonce": B64.encode(&nonce),
        "ct": B64.encode(&ct),
        "createdAt": data.created_at,
    });
    store::set(&record_key(&data.username), &record.to_string());
    Ok(())
}

/// Crea un nuovo account locale cifrato con la password.
pub fn create(username: &str, password: &str, display_name: &str) -> Result<AccountData, VaultError> {
    if exists(username) {
        return Err(VaultError::Exists);
    }
    let data = AccountData {
        username: username.trim().to_string(),
        display_name: display_name.trim().to_string(),
        created_at: store::now_ms(),
    };
    persist(&data, password)?;
    Ok(data)
}

fn b64_field(v: &Value, name: &str, expect_len: Option<usize>) -> Result<Vec<u8>, VaultError> {
    let s = v.get(name).and_then(|x| x.as_str()).ok_or(VaultError::Corrupt)?;
    let bytes = B64.decode(s).map_err(|_| VaultError::Corrupt)?;
    if let Some(n) = expect_len {
        if bytes.len() != n {
            return Err(VaultError::Corrupt);
        }
    }
    Ok(bytes)
}

/// Sblocca l'archivio dell'account. Utente inesistente e password sbagliata danno `VaultError::Auth`.
pub fn unlock(username: &str, password: &str) -> Result<AccountData, VaultError> {
    let raw = store::get(&record_key(username)).ok_or(VaultError::Auth)?;
    let v: Value = serde_json::from_str(&raw).map_err(|_| VaultError::Corrupt)?;
    if v.get("v").and_then(|x| x.as_u64()) != Some(1) || v.get("kdf").and_then(|x| x.as_str()) != Some("argon2id") {
        return Err(VaultError::Corrupt);
    }
    // Limiti sull'intestazione: un record manomesso non deve poter causare allocazioni enormi.
    let m = v.get("m").and_then(|x| x.as_u64()).ok_or(VaultError::Corrupt)?;
    let t = v.get("t").and_then(|x| x.as_u64()).ok_or(VaultError::Corrupt)?;
    let p = v.get("p").and_then(|x| x.as_u64()).ok_or(VaultError::Corrupt)?;
    if !(8..=200 * 1024).contains(&m) || !(1..=10).contains(&t) || !(1..=8).contains(&p) {
        return Err(VaultError::Corrupt);
    }
    let (m, t, p) = (m as u32, t as u32, p as u32);
    let salt = b64_field(&v, "salt", Some(16))?;
    let nonce = b64_field(&v, "nonce", Some(12))?;
    let ct = b64_field(&v, "ct", None)?;
    if ct.len() < 16 {
        return Err(VaultError::Corrupt);
    }
    let mut key = derive_key(password, &salt, m, t, p)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| VaultError::Corrupt)?;
    let aad = aad_for(m, t, p, username);
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: &ct,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| VaultError::Auth)?;
    for b in key.iter_mut() {
        *b = 0;
    }
    let data: AccountData = serde_json::from_slice(&plaintext).map_err(|_| VaultError::Corrupt)?;
    if data.username.to_lowercase() != username.trim().to_lowercase() {
        return Err(VaultError::Corrupt);
    }
    Ok(data)
}
