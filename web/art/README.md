# Pictures

Every picture on the site comes from `scene.py`. There are no stock photos.

```bash
python3.13 -m venv venv && venv/bin/pip install bpy==5.3.1 pillow
mkdir -p tex out
venv/bin/python textures.py tex <a serif .ttf file>             # banknotes, coins, dials
venv/bin/python scene.py tex out keys --samples 64              # one still
venv/bin/python scene.py tex out hero --size 1280x720 --samples 20 --frames 0:80:1   # the opening sequence
venv/bin/python scene.py tex out/tall hero --size 640x1136 --samples 20 --frames 0:80:2  # the same, for phones
```

Then save them as WebP in `web/public/art`.
