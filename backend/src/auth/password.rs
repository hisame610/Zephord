use anyhow::{anyhow, Context};
use argon2::{
    password_hash::{rand_core::OsRng, Error as PasswordHashError, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use tokio::sync::Semaphore;

use crate::error::AppResult;

static ARGON2_SEMAPHORE: Semaphore = Semaphore::const_new(4);

pub async fn hash_password(password: String) -> AppResult<String> {
    let _permit = ARGON2_SEMAPHORE
        .acquire()
        .await
        .context("Argon2 concurrency semaphore closed")?;

    let hash = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
        let salt = SaltString::generate(&mut OsRng);
        let argon2 = Argon2::default();
        let password_hash = argon2
            .hash_password(password.as_bytes(), &salt)
            .map_err(|err| anyhow!("Failed to hash password: {err}"))?;
        Ok(password_hash.to_string())
    })
    .await
    .context("Password hashing task failed")??;

    Ok(hash)
}

pub async fn verify_password(password: String, password_hash: String) -> AppResult<bool> {
    let _permit = ARGON2_SEMAPHORE
        .acquire()
        .await
        .context("Argon2 concurrency semaphore closed")?;

    let is_valid = tokio::task::spawn_blocking(move || -> anyhow::Result<bool> {
        let parsed_hash = PasswordHash::new(&password_hash)
            .map_err(|err| anyhow!("Invalid stored password hash: {err}"))?;

        match Argon2::default().verify_password(password.as_bytes(), &parsed_hash) {
            Ok(()) => Ok(true),
            Err(PasswordHashError::Password) => Ok(false),
            Err(err) => Err(anyhow!("Failed to verify password: {err}")),
        }
    })
    .await
    .context("Password verification task failed")??;

    Ok(is_valid)
}
