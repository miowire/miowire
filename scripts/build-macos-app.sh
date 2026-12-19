#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: $0 <app-out-dir> [arch]" >&2
  exit 1
fi

APP_DIR="$1"
ARCH="${2:-arm64}"

case "$ARCH" in
  arm64)
    RUST_TARGET="aarch64-apple-darwin"
    ;;
  x86_64)
    RUST_TARGET="x86_64-apple-darwin"
    ;;
  *)
    echo "Unsupported macOS arch: $ARCH" >&2
    exit 1
    ;;
esac

export CARGO_PROFILE_RUNNER_OPT_LEVEL="${CARGO_PROFILE_RUNNER_OPT_LEVEL:-s}"
export CARGO_PROFILE_RUNNER_LTO="${CARGO_PROFILE_RUNNER_LTO:-thin}"
export CARGO_PROFILE_RUNNER_CODEGEN_UNITS="${CARGO_PROFILE_RUNNER_CODEGEN_UNITS:-4}"
export CARGO_PROFILE_RUNNER_PANIC="${CARGO_PROFILE_RUNNER_PANIC:-abort}"
export CARGO_PROFILE_RUNNER_DEBUG="${CARGO_PROFILE_RUNNER_DEBUG:-0}"
export CARGO_PROFILE_RUNNER_STRIP="${CARGO_PROFILE_RUNNER_STRIP:-symbols}"
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-15.0}"

APP_NAME="$(python3 -c 'import json; print(json.load(open("nsh.json", encoding="utf-8"))["name"])')"

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources/nsh" "$APP_DIR/Contents/Frameworks"

echo "Building frontend bundle for macOS ($APP_NAME, $ARCH)..."
nsh build --release -o "$APP_DIR/Contents/Resources/nsh"
rm -f "$APP_DIR/Contents/Resources/nsh/bundle.js" "$APP_DIR/Contents/Resources/nsh/bundle.js.map"

python3 - "$PWD" <<'PY'
import os, re, sys

repo_root = os.path.abspath(sys.argv[1]).replace("\\", "/")
cargo_toml = open("ext/miowire-native/Cargo.toml", "r", encoding="utf-8").read()
m = re.search(r'nsh-core\s*=\s*"([^"]+)"', cargo_toml)
nsh_ver = (m.group(1).lstrip("=") if m else "0.10.1")

pruned_root = os.path.join(".nsh", "pruned-runner")
runner_dir = os.path.join(pruned_root, "macos-app")
os.makedirs(runner_dir, exist_ok=True)

with open(os.path.join(pruned_root, "Cargo.toml"), "w", encoding="utf-8") as f:
    f.write("""[workspace]
resolver = "3"
members = ["macos-app"]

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
name = "miowire-macos-app"
version = "0.0.0"
edition = "2024"
publish = false

[[bin]]
name = "miowire-macos-app"
path = "main.rs"

[dependencies]
nsh-macos-app = {{ version = "={nsh_ver}", default-features = false, features = ["js", "editor", "highlight", "updater"] }}
nsh-core = {{ version = "={nsh_ver}" }}
nsh-base = {{ version = "={nsh_ver}", default-features = false, features = ["editor", "highlight"] }}
app_miowire_native = {{ package = "miowire-native", path = "{repo_root}/ext/miowire-native" }}

[target.'cfg(target_os = "macos")'.dependencies]
nsh-platform-macos = {{ version = "={nsh_ver}", default-features = false }}
""")

with open(os.path.join(runner_dir, "main.rs"), "w", encoding="utf-8") as f:
    f.write("""//! The macOS release runner with pruned `nsh/base` parts and `miowire-native`.

fn main() -> std::process::ExitCode {
    #[cfg(target_os = "macos")]
    nsh_platform_macos::set_ui_sets(vec![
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
    #[cfg(target_os = "macos")]
    nsh_platform_macos::set_components(app_components);
    nsh_macos_app::main()
}

#[cfg(target_os = "macos")]
fn set_app_miowire_native() -> nsh_core::element::Registry {
    #[allow(unused_imports)]
    use app_miowire_native::*;
    __nsh_native_module()
}

#[cfg(target_os = "macos")]
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_module as __nsh_native_module;

#[cfg(target_os = "macos")]
fn app_components(__nsh_components: &nsh_platform_macos::Components) {
    {
        #[allow(unused_imports)]
        use app_miowire_native::*;
        __nsh_native_components_macos(__nsh_components);
    }
}

#[cfg(target_os = "macos")]
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_components as __nsh_native_components_macos;
""")
PY

MANIFEST=".nsh/pruned-runner/macos-app/Cargo.toml"
TARGET_DIR="$PWD/.nsh/rust/target"
HOST_ARCH="$(uname -m)"
echo "Building pruned macOS runner (features: js,editor,highlight,updater)..."
if [ "$HOST_ARCH" != "$ARCH" ]; then
  cargo build --manifest-path "$MANIFEST" --target-dir "$TARGET_DIR" --target "$RUST_TARGET" --profile runner
  BUILT_BIN="$TARGET_DIR/$RUST_TARGET/runner/miowire-macos-app"
else
  cargo build --manifest-path "$MANIFEST" --target-dir "$TARGET_DIR" --profile runner
  BUILT_BIN="$TARGET_DIR/runner/miowire-macos-app"
fi

if [ ! -f "$BUILT_BIN" ]; then
  echo "Built macOS runner binary not found at $BUILT_BIN" >&2
  exit 1
fi

cp "$BUILT_BIN" "$APP_DIR/Contents/MacOS/$APP_NAME"
chmod 0755 "$APP_DIR/Contents/MacOS/$APP_NAME"

WORK_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

ICON_PATH="$(python3 -c 'import json; print(json.load(open("nsh.json", encoding="utf-8")).get("icon", "assets/icon.png"))')"
if [ -f "$ICON_PATH" ]; then
  ICONSET="$WORK_DIR/AppIcon.iconset"
  mkdir -p "$ICONSET"
  for sz in 16 32 128 256 512; do
    sz2=$((sz * 2))
    sips -z "$sz" "$sz" "$ICON_PATH" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
    sips -z "$sz2" "$sz2" "$ICON_PATH" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/AppIcon.icns"
fi

printf 'APPL????' > "$APP_DIR/Contents/PkgInfo"

python3 - "$APP_DIR" <<'PY'
import json, os, plistlib, sys

app_dir = sys.argv[1]
with open("nsh.json", "r", encoding="utf-8") as f:
    meta = json.load(f)

app_name = meta["name"]
plist_data = {
    "CFBundleDevelopmentRegion": "en",
    "CFBundleExecutable": app_name,
    "CFBundleIdentifier": meta["id"],
    "CFBundleName": app_name,
    "CFBundleDisplayName": app_name,
    "CFBundlePackageType": "APPL",
    "CFBundleShortVersionString": meta["version"],
    "CFBundleVersion": str(meta.get("build", 1)),
    "CFBundleIconFile": "AppIcon",
    "LSMinimumSystemVersion": "15.0",
    "NSHighResolutionCapable": True,
    "CFBundleLocalizations": ["en", "zh"],
    "NSAppTransportSecurity": {"NSAllowsArbitraryLoads": True},
}
extra = meta.get("macos", {}).get("infoPlist", {})
if isinstance(extra, dict):
    plist_data.update(extra)

with open(os.path.join(app_dir, "Contents", "Info.plist"), "wb") as f:
    plistlib.dump(plist_data, f)

nsh_dir = os.path.join(app_dir, "Contents", "Resources", "nsh")
app_json_path = os.path.join(nsh_dir, "app.json")
app_json = {
    "name": app_name,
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
        "name": app_name,
        "url": updater["url"],
        "source": updater.get("source", "runtime"),
        "publicKey": updater["publicKey"],
        "build": meta.get("build", 1),
    }
    with open(os.path.join(assets_dir, "nsh-updater.json"), "w", encoding="utf-8") as f:
        json.dump(feed, f, ensure_ascii=False, separators=(",", ":"))
PY

ARCH_INFO="$(file "$APP_DIR/Contents/MacOS/$APP_NAME")"
echo "Built macOS binary: $ARCH_INFO"
if ! echo "$ARCH_INFO" | grep -q "$ARCH"; then
  echo "Expected $ARCH macOS binary at $APP_DIR/Contents/MacOS/$APP_NAME" >&2
  exit 1
fi

for req in \
  "$APP_DIR/Contents/Info.plist" \
  "$APP_DIR/Contents/Resources/AppIcon.icns" \
  "$APP_DIR/Contents/Resources/nsh/bundle.nshc" \
  "$APP_DIR/Contents/Resources/nsh/app.json" \
  "$APP_DIR/Contents/Resources/nsh/capabilities.json" \
  "$APP_DIR/Contents/Resources/nsh/assets/nsh-updater.json"
do
  if [ ! -f "$req" ]; then
    echo "Missing macOS bundle file: $req" >&2
    exit 1
  fi
done
ls -lh "$APP_DIR/Contents/MacOS/$APP_NAME"
