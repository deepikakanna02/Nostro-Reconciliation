# Pictures

Every picture on the site comes from `scene.py`. There are no stock photos.

```bash
python3.13 -m venv venv && venv/bin/pip install bpy==5.3.1 pillow
mkdir -p tex out
venv/bin/python textures.py tex <a serif .ttf file>             # banknotes, coins, dials
venv/bin/python scene.py tex out keys --samples 64              # one still
venv/bin/python scene.py tex out hero --size 2560x1440 --samples 48 --frames 0:77:76   # the opening: first and last frame, where the page rests
venv/bin/python scene.py tex out hero --size 1920x1080 --samples 24 --frames 1:76:1    # the frames in between
venv/bin/python scene.py tex out/tall hero --size 960x1704 --samples 24 --frames 0:78:2  # the same, for phones
```

Then save them as WebP in `web/public/art`.
