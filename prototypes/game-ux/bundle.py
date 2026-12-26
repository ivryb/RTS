"""Packs one direction into a single HTML file that opens anywhere: python3 prototypes/game-ux/bundle.py cs2 out.html"""
import base64, json, pathlib, re, sys
here = pathlib.Path(__file__).parent; name, out = sys.argv[1:]
html = (here / f"{name}.html").read_text()
code = lambda file: re.sub(r"^export \{ DATA \};$|^import \{ DATA \}.*$", "", (here / file).read_text(), flags=re.M).replace("export const", "const")
b64 = lambda path: base64.b64encode(path.read_bytes()).decode()
html = re.sub(r"url\(\"?(fonts/[\w.-]+)\"?\)", lambda m: f"url(data:font/woff2;base64,{b64(here / m[1])})", html)
shared = code("data.js") + code("shared.js"); page = re.sub(r'^import .*shared\.js";$', "", html[html.index('<script type="module">') + 22:], flags=re.M)
kinds = r"^(hex|rts|thumb|cut)"
files = {f"backdrops/{p.name}": b64(p) for p in (here / "backdrops").iterdir() if re.match(kinds, p.name) and p.name.rsplit("-", 1)[0] in html + shared or p.stem in html or p.name.startswith(("thumb", "cut")) or name in ("c", "cs2") and ("-opening-" in p.name or name == "cs2" and re.search(r"-(menu|load)-", p.name))}
files.update({f"../../assets/ui/{p.name}": b64(p) for p in (here / "../../assets/ui").glob("*-portrait.webp")})
if name == "cs2": files = {k: v for k, v in files.items() if "assets/ui" not in k}; files.update({f"units/{p.name}": b64(p) for p in (here / "units").iterdir()})
for k in files: assert files[k]
# Every picture path in the sketch goes through FILE, which hands out a blob made from the packed bytes.
names = re.search(r"^import \{(.*)\} from .*shared\.js", html, flags=re.M)[1]
packed = f"const {{{names}}} = (() => {{\n{shared}\nreturn {{{names}}};\n}})();\n{page}"
packed = re.sub(r'src="((?:backdrops|units|\.\./\.\./assets/ui)/[^"]*\.webp)"', r'src="${FILE(`\1`)}"', packed)
packed = re.sub(r'last = `(backdrops/.*?\.webp)`; if', r'last = FILE(`\1`); if', packed)
packed = re.sub(r'frame = `(backdrops/.*?\.webp)`, picture', r'frame = FILE(`\1`), picture', packed)
boot = f"const PACKED = {json.dumps(files)}, URLS = {{}};\nconst FILE = (path) => URLS[path] ??= URL.createObjectURL(new Blob([Uint8Array.from(atob(PACKED[path]), (c) => c.charCodeAt(0))], {{ type: 'image/webp' }}));\n"
head = html[:html.index('<script type="module">') + 22]
pathlib.Path(out).write_text(head + "\n" + boot + packed)
print(out, len(files), "pictures", round(len(head + boot + packed) / 1e6, 1), "MB")
