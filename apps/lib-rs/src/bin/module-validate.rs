//! Validate Craft module manifests using the Rust runtime.
//!
//! The same manifest is validated by every runtime, so a manifest that
//! passes here passes in the TypeScript, Go and Python services too.
//! Running all four is part of `make module validate`.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use craft_lib_rs::module::parse_manifest;

const SKIP_DIRECTORIES: [&str; 4] = ["node_modules", ".git", "target", ".venv"];

/// Collect every manifest file under the given targets.
fn find_manifests(targets: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut found: Vec<PathBuf> = Vec::new();

    for target in targets {
        let path = Path::new(target);
        if !path.exists() {
            // A missing directory simply means there are no modules yet.
            println!("  --   {target}: path does not exist, skipping");
            continue;
        }

        if path.is_file() {
            found.push(path.to_path_buf());
            continue;
        }

        collect_manifests(path, &mut found)?;
    }

    found.sort();
    found.dedup();
    Ok(found)
}

/// Walk a directory, collecting manifest files.
fn collect_manifests(directory: &Path, found: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = fs::read_dir(directory).map_err(|error| error.to_string())?;

    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        let name = entry.file_name();

        if path.is_dir() {
            let name = name.to_string_lossy();
            if SKIP_DIRECTORIES.contains(&name.as_ref()) {
                continue;
            }
            collect_manifests(&path, found)?;
            continue;
        }

        let name = name.to_string_lossy();
        if name == "manifest.yaml" || name == "manifest.yml" {
            found.push(path);
        }
    }

    Ok(())
}

fn main() -> ExitCode {
    let targets: Vec<String> = std::env::args().skip(1).collect();
    let targets = if targets.is_empty() {
        vec!["modules".to_owned()]
    } else {
        targets
    };

    let manifests = match find_manifests(&targets) {
        Ok(manifests) => manifests,
        Err(error) => {
            eprintln!("module-validate: {error}");
            return ExitCode::FAILURE;
        }
    };

    if manifests.is_empty() {
        println!("No module manifests found.");
        return ExitCode::SUCCESS;
    }

    let mut failures = 0_usize;

    for path in &manifests {
        let source = match fs::read_to_string(path) {
            Ok(source) => source,
            Err(error) => {
                failures += 1;
                println!("  FAIL  {}", path.display());
                println!("        cannot read file: {error}");
                continue;
            }
        };

        match parse_manifest(&source) {
            Ok(manifest) => println!("  ok    {} ({})", path.display(), manifest.id),
            Err(error) => {
                failures += 1;
                println!("  FAIL  {}", path.display());
                println!("        {error}");
            }
        }
    }

    println!();
    if failures == 0 {
        println!("{} manifest(s) valid.", manifests.len());
        ExitCode::SUCCESS
    } else {
        println!("{failures} of {} manifest(s) invalid.", manifests.len());
        ExitCode::FAILURE
    }
}
