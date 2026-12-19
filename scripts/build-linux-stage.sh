#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <stage-dir> <tarball-out>" >&2
  exit 1
fi

STAGE_DIR="$1"
TARBALL_OUT="$2"

export CARGO_PROFILE_RUNNER_OPT_LEVEL="${CARGO_PROFILE_RUNNER_OPT_LEVEL:-s}"
export CARGO_PROFILE_RUNNER_LTO="${CARGO_PROFILE_RUNNER_LTO:-thin}"
export CARGO_PROFILE_RUNNER_CODEGEN_UNITS="${CARGO_PROFILE_RUNNER_CODEGEN_UNITS:-4}"
export CARGO_PROFILE_RUNNER_PANIC="${CARGO_PROFILE_RUNNER_PANIC:-abort}"
export CARGO_PROFILE_RUNNER_DEBUG="${CARGO_PROFILE_RUNNER_DEBUG:-0}"
export CARGO_PROFILE_RUNNER_STRIP="${CARGO_PROFILE_RUNNER_STRIP:-symbols}"

APP_NAME="$(python3 -c 'import json; print(json.load(open("nsh.json", encoding="utf-8"))["name"])')"

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/nsh"

echo "Building frontend bundle for Linux ($APP_NAME)..."
nsh build --release -o "$STAGE_DIR/nsh"
rm -f "$STAGE_DIR/nsh/bundle.js" "$STAGE_DIR/nsh/bundle.js.map"

python3 - "$PWD" <<'PY'
import os, re, sys

repo_root = os.path.abspath(sys.argv[1]).replace("\\", "/")
cargo_toml = open("ext/miowire-native/Cargo.toml", "r", encoding="utf-8").read()
m = re.search(r'nsh-core\s*=\s*"([^"]+)"', cargo_toml)
nsh_ver = (m.group(1).lstrip("=") if m else "0.10.1")

pruned_root = os.path.join(".nsh", "pruned-runner")
runner_dir = os.path.join(pruned_root, "linux-app")
os.makedirs(runner_dir, exist_ok=True)

with open(os.path.join(pruned_root, "Cargo.toml"), "w", encoding="utf-8") as f:
    f.write("""[workspace]
resolver = "3"
members = ["linux-app"]

[profile.runner]
inherits = "release"
opt-level = "s"
lto = "thin"
codegen-units = 4
panic = "abort"
debug = 0
strip = "symbols"

[profile.runner.build-override]
strip = "none"
""")

with open(os.path.join(runner_dir, "Cargo.toml"), "w", encoding="utf-8") as f:
    f.write(f"""[package]
name = "miowire-linux-app"
version = "0.0.0"
edition = "2024"
publish = false

[[bin]]
name = "miowire-linux-app"
path = "main.rs"

[dependencies]
nsh-linux-app = {{ version = "={nsh_ver}", default-features = false, features = ["js", "editor", "highlight", "updater", "net", "webp"] }}
nsh-core = {{ version = "={nsh_ver}" }}
nsh-base = {{ version = "={nsh_ver}", default-features = false, features = ["editor", "highlight"] }}
app_miowire_native = {{ package = "miowire-native", path = "{repo_root}/ext/miowire-native" }}

[target.'cfg(target_os = "linux")'.dependencies]
nsh-platform-linux = {{ version = "={nsh_ver}", default-features = false }}
""")

with open(os.path.join(runner_dir, "main.rs"), "w", encoding="utf-8") as f:
    f.write("""//! The Linux release runner with pruned `nsh/base` parts and `miowire-native`.

fn main() -> std::process::ExitCode {
    #[cfg(target_os = "linux")]
    nsh_platform_linux::set_ui_sets(vec![
        nsh_base::registry_of([
            nsh_base::parts::core,
            nsh_base::parts::menu,
            nsh_base::parts::overlays,
            nsh_base::parts::select,
            nsh_base::parts::tree,
            nsh_base::parts::editor,
            nsh_base::parts::data_table,
            nsh_base::parts::resizable,
        ]),
        set_app_miowire_native(),
    ]);
    #[cfg(target_os = "linux")]
    nsh_platform_linux::set_components(app_components);
    nsh_linux_app::main()
}

#[cfg(target_os = "linux")]
fn set_app_miowire_native() -> nsh_core::element::Registry {
    #[allow(unused_imports)]
    use app_miowire_native::*;
    __nsh_native_module()
}

#[cfg(target_os = "linux")]
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_module as __nsh_native_module;

#[cfg(target_os = "linux")]
fn app_components(__nsh_components: &nsh_platform_linux::Components) {
    {
        #[allow(unused_imports)]
        use app_miowire_native::*;
        __nsh_native_components_linux(__nsh_components);
    }
}

#[cfg(target_os = "linux")]
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_components as __nsh_native_components_linux;
""")
PY

MANIFEST=".nsh/pruned-runner/linux-app/Cargo.toml"
TARGET_DIR="$PWD/.nsh/rust/target"
echo "Building pruned Linux runner (features: js,editor,highlight,updater,net,webp)..."
cargo build --manifest-path "$MANIFEST" --target-dir "$TARGET_DIR" --profile runner

BUILT_BIN="$TARGET_DIR/runner/miowire-linux-app"

if [ ! -f "$BUILT_BIN" ]; then
  echo "Built Linux runner binary not found at $BUILT_BIN" >&2
  exit 1
fi

cp "$BUILT_BIN" "$STAGE_DIR/$APP_NAME"
chmod 0755 "$STAGE_DIR/$APP_NAME"

python3 - "$STAGE_DIR/nsh" <<'PY'
import json, os, sys

nsh_dir = sys.argv[1]
with open("nsh.json", "r", encoding="utf-8") as f:
    meta = json.load(f)

app_json_path = os.path.join(nsh_dir, "app.json")
app_json = {
    "name": meta["name"],
    "id": meta["id"],
    "version": meta["version"],
    "appearance": meta.get("appearance", "system"),
    "singleInstance": bool(meta.get("singleInstance", False)),
}
if os.path.exists(app_json_path):
    with open(app_json_path, "r", encoding="utf-8") as f:
        existing = json.load(f)
    for k, v in existing.items():
        app_json.setdefault(k, v)
app_json["version"] = meta["version"]
with open(app_json_path, "w", encoding="utf-8") as f:
    json.dump(app_json, f, ensure_ascii=False, separators=(",", ":"))

assets_dir = os.path.join(nsh_dir, "assets")
os.makedirs(assets_dir, exist_ok=True)
updater = meta.get("updater")
if updater:
    feed = {
        "id": meta["id"],
        "version": meta["version"],
        "name": meta["name"],
        "url": updater["url"],
        "source": updater.get("source", "runtime"),
        "publicKey": updater["publicKey"],
        "build": meta.get("build", 1),
    }
    with open(os.path.join(assets_dir, "nsh-updater.json"), "w", encoding="utf-8") as f:
        json.dump(feed, f, ensure_ascii=False, separators=(",", ":"))
PY

for req in \
  "$STAGE_DIR/$APP_NAME" \
  "$STAGE_DIR/nsh/bundle.nshc" \
  "$STAGE_DIR/nsh/app.json" \
  "$STAGE_DIR/nsh/capabilities.json" \
  "$STAGE_DIR/nsh/assets/nsh-updater.json"
do
  if [ ! -f "$req" ]; then
    echo "Missing staged Linux output: $req" >&2
    exit 1
  fi
done

mkdir -p "$(dirname "$TARBALL_OUT")"
tar -C "$(dirname "$STAGE_DIR")" -czf "$TARBALL_OUT" "$(basename "$STAGE_DIR")"
ls -lh "$STAGE_DIR/$APP_NAME" "$TARBALL_OUT"
