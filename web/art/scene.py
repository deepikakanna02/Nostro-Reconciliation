"""Every picture on the site, modelled and lit in code and rendered with Blender Cycles.
  scene.py <texture dir> <out dir> <shot> [--size WxH] [--samples N] [--frames a:b:step]
Shots: hero (an image sequence), missing, unexpected, duplicate, fee, amount, date, pairs, keys, scale
"""
import argparse, math, random, sys
import bpy
import bmesh
from mathutils import Vector

ap = argparse.ArgumentParser()
ap.add_argument('tex'); ap.add_argument('out'); ap.add_argument('shot')
ap.add_argument('--size', default='1200x1350'); ap.add_argument('--samples', type=int, default=96); ap.add_argument('--frames', default='0:1:1')
args = ap.parse_args()
random.seed(7)
pi, tau = math.pi, math.tau
HERO_FRAMES = 80

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


# --- materials ---------------------------------------------------------------
def material(name, colour, metal=0.0, rough=0.4, coat=0.0, noise=0.0, bump=0.0, scale=40.0, stretch=(1, 1, 1), emit=0.0):
    m = bpy.data.materials.new(name)
    n, l = m.node_tree.nodes, m.node_tree.links
    b = n['Principled BSDF']
    b.inputs['Base Color'].default_value = (*colour, 1)
    b.inputs['Metallic'].default_value = metal
    b.inputs['Roughness'].default_value = rough
    b.inputs['Coat Weight'].default_value = coat
    b.inputs['Coat Roughness'].default_value = 0.06
    if emit:
        b.inputs['Emission Color'].default_value = (*colour, 1); b.inputs['Emission Strength'].default_value = emit
    if noise or bump:
        c, mp, t = n.new('ShaderNodeTexCoord'), n.new('ShaderNodeMapping'), n.new('ShaderNodeTexNoise')
        mp.inputs['Scale'].default_value = stretch; t.inputs['Scale'].default_value = scale; t.inputs['Detail'].default_value = 8
        l.new(c.outputs['Object'], mp.inputs[0]); l.new(mp.outputs[0], t.inputs['Vector'])
        if noise:
            r = n.new('ShaderNodeMapRange'); r.inputs[3].default_value = max(0.02, rough - noise); r.inputs[4].default_value = rough + noise
            l.new(t.outputs[0], r.inputs[0]); l.new(r.outputs[0], b.inputs['Roughness'])
        if bump:
            k = n.new('ShaderNodeBump'); k.inputs['Strength'].default_value = bump; k.inputs['Distance'].default_value = 0.01
            l.new(t.outputs[0], k.inputs['Height']); l.new(k.outputs[0], b.inputs['Normal'])
    return m


def picture(name, file, rough=0.6, metal=0.0, colour=None, bump=0.0):
    m = material(name, colour or (1, 1, 1), metal, rough)
    n, l = m.node_tree.nodes, m.node_tree.links
    t = n.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(f'{args.tex}/{file}')
    if bump:
        t.image.colorspace_settings.name = 'Non-Color'
        k = n.new('ShaderNodeBump'); k.inputs['Strength'].default_value = bump; k.inputs['Distance'].default_value = 0.004
        l.new(t.outputs[0], k.inputs['Height']); l.new(k.outputs[0], n['Principled BSDF'].inputs['Normal'])
    else:
        l.new(t.outputs[0], n['Principled BSDF'].inputs['Base Color'])
    return m


RED = (0.55, 0.004, 0.008)
red = material('red lacquer', RED, 0.0, 0.25, coat=1.0)
steel = material('steel', (0.42, 0.43, 0.45), 1, 0.28, noise=0.1, scale=18)
dark = material('dark steel', (0.09, 0.092, 0.1), 1, 0.38, noise=0.12, scale=10)
chrome = material('chrome', (0.8, 0.8, 0.82), 1, 0.08)
gold = material('gold', (0.83, 0.52, 0.17), 1, 0.2, noise=0.08, scale=14)
wall = material('wall', (0.035, 0.036, 0.04), 0.2, 0.55, bump=0.5, scale=9)
floor = material('floor', (0.012, 0.012, 0.014), 0, 0.22, noise=0.16, bump=0.35, scale=5)
black = material('black', (0.004, 0.004, 0.005), 0, 0.6)
paper_side = material('paper edges', (0.50, 0.51, 0.47), 0, 0.85, bump=1.0, scale=6, stretch=(0.6, 0.6, 130))
strap = material('strap', (0.55, 0.53, 0.48), 0, 0.7)
strap_red = material('red strap', (0.62, 0.006, 0.01), 0, 0.5)
note, note_red = picture('note', 'note.png', 0.75), picture('note red', 'note-red.png', 0.75)
coin_face = picture('coin face', 'coin.png', 0.22, 1, (0.83, 0.52, 0.17), bump=0.9)
silver_face = picture('silver face', 'coin.png', 0.2, 1, (0.6, 0.61, 0.63), bump=0.9)
dial_face = picture('dial', 'dial.png', 0.4)


# --- shapes ------------------------------------------------------------------
def add(mesh, mat=None, loc=(0, 0, 0), rot=(0, 0, 0), parent=None, smooth=False, bevel=0.0):
    o = bpy.data.objects.new(mesh.name, mesh)
    scene.collection.objects.link(o)
    o.location, o.rotation_euler, o.parent = loc, rot, parent
    if mat and not mesh.materials: mesh.materials.append(mat)
    if smooth:
        for p in mesh.polygons: p.use_smooth = True
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL'); b.width, b.segments, b.limit_method, b.angle_limit = bevel, 3, 'ANGLE', math.radians(30)
        for p in mesh.polygons: p.use_smooth = True
        o.modifiers.new('wn', 'WEIGHTED_NORMAL').keep_sharp = True
    return o


def empty(loc=(0, 0, 0), rot=(0, 0, 0), parent=None):
    o = bpy.data.objects.new('empty', None); scene.collection.objects.link(o)
    o.location, o.rotation_euler, o.parent = loc, rot, parent
    return o


def box_mesh(x, y, z):
    m = bpy.data.meshes.new('box'); b = bmesh.new()
    bmesh.ops.create_cube(b, size=1); bmesh.ops.scale(b, vec=(x, y, z), verts=b.verts)
    b.to_mesh(m); b.free(); return m


def box(size, mat, loc, rot=(0, 0, 0), parent=None, bevel=0.01):
    return add(box_mesh(*size), mat, loc, rot, parent, bevel=bevel)


def lathe(profile, steps=128, sharp=0.5):
    """Spins (radius, height) points round the z axis."""
    m = bpy.data.meshes.new('lathe'); v, f = [], []
    for i in range(steps):
        a = tau * i / steps
        v += [(r * math.cos(a), r * math.sin(a), h) for r, h in profile]
    k = len(profile)
    for i in range(steps):
        for j in range(k - 1):
            a, b = i * k + j, ((i + 1) % steps) * k + j
            f.append((a, b, b + 1, a + 1))
    m.from_pydata(v, [], f)
    b = bmesh.new(); b.from_mesh(m); bmesh.ops.remove_doubles(b, verts=b.verts, dist=1e-5); bmesh.ops.recalc_face_normals(b, faces=b.faces)
    for e in b.edges:
        if len(e.link_faces) == 2 and e.calc_face_angle(0) > sharp: e.smooth = False
    b.to_mesh(m); b.free()
    for p in m.polygons: p.use_smooth = True
    return m


def cyl(r, h, mat, loc, rot=(0, 0, 0), parent=None, edge=0.01, steps=64):
    e = min(edge, r * .4, h * .4)
    return add(lathe([(0, -h / 2), (r - e, -h / 2), (r, -h / 2 + e), (r, h / 2 - e), (r - e, h / 2), (0, h / 2)], steps), mat, loc, rot, parent)


def torus(R, r, mat, loc, rot=(0, 0, 0), parent=None):
    return add(lathe([(R + r * math.cos(tau * i / 24), r * math.sin(tau * i / 24)) for i in range(25)], 128, 9), mat, loc, rot, parent)


def bundle_mesh(band, top=None):
    """A strapped bundle of notes: 15.6 x 6.6 x 1.3 units."""
    x, y, z = .78, .332, .066
    m = bpy.data.meshes.new('bundle'); b = bmesh.new(); uv = b.loops.layers.uv.new()
    bmesh.ops.create_cube(b, size=2); bmesh.ops.scale(b, vec=(x, y, z), verts=b.verts)
    for f in b.faces:
        flat = abs(f.normal.z) > .9; f.material_index = 0 if flat else 1
        for l in f.loops: l[uv].uv = ((l.vert.co.x / x + 1) / 2, (l.vert.co.y / y + 1) / 2)
    g = bmesh.ops.create_cube(b, size=2)['verts']; bmesh.ops.scale(b, vec=(.085, y + .004, z + .004), verts=g)
    for f in {f for q in g for f in q.link_faces}: f.material_index = 2
    b.to_mesh(m); b.free()
    for q in (top or note, paper_side, band): m.materials.append(q)
    return m


plain, marked = bundle_mesh(strap), bundle_mesh(strap_red)


def jitter(a): return random.uniform(-a, a)


def coin_mesh(body, face, r=.5, h=.085):
    reeds = 120; m = bpy.data.meshes.new('coin'); b = bmesh.new(); uv = b.loops.layers.uv.new()
    def ring(rad, z, reed=0): return [b.verts.new(((rad - (reed if i % 2 else 0)) * math.cos(tau * i / (reeds * 2)), (rad - (reed if i % 2 else 0)) * math.sin(tau * i / (reeds * 2)), z)) for i in range(reeds * 2)]
    hh = h / 2
    rings = [ring(r * .9, -hh + .008), ring(r * .92, -hh), ring(r * .985, -hh), ring(r, -hh + .008, .007), ring(r, hh - .008, .007), ring(r * .985, hh), ring(r * .92, hh), ring(r * .9, hh - .008)]
    for p, q in zip(rings, rings[1:]):
        for i in range(reeds * 2): b.faces.new((p[i], p[(i + 1) % (reeds * 2)], q[(i + 1) % (reeds * 2)], q[i]))
    for f in (b.faces.new(list(reversed(rings[0]))), b.faces.new(rings[-1])):
        f.material_index = 1
        for l in f.loops: l[uv].uv = (l.vert.co.x / (r * 1.8) + .5, l.vert.co.y / (r * 1.8) + .5)
    b.to_mesh(m); b.free(); m.materials.append(body); m.materials.append(face)
    return m


gold_coin, silver_coin = coin_mesh(gold, coin_face), coin_mesh(steel, silver_face)
red_coin = coin_mesh(red, red)
red_slice = coin_mesh(strap_red, strap_red)


def stack(mesh, n, loc, slop=.02, h=.087, parent=None):
    for i in range(n): add(mesh, None, (loc[0] + jitter(slop), loc[1] + jitter(slop), loc[2] + h * (i + .5)), (0, 0, random.uniform(0, tau)), parent)


def area(loc, target, size, power, colour=(1, 1, 1), sy=None):
    l = bpy.data.lights.new('area', 'AREA'); l.energy, l.color, l.size = power, colour, size
    if sy: l.shape, l.size_y = 'RECTANGLE', sy
    o = bpy.data.objects.new('area', l); scene.collection.objects.link(o)
    o.location = loc; o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    return o


def camera(loc, target, lens=50, focus=None, fstop=4.0):
    c = bpy.data.cameras.new('cam'); c.lens = lens; o = bpy.data.objects.new('cam', c); scene.collection.objects.link(o)
    o.location = loc; o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler(); scene.camera = o
    if focus is not None: c.dof.use_dof, c.dof.focus_distance, c.dof.aperture_fstop = True, (Vector(focus) - Vector(loc)).length, fstop
    return o


def world(v):
    w = bpy.data.worlds.new('w'); scene.world = w
    w.node_tree.nodes['Background'].inputs[0].default_value = (v, v, v * 1.1, 1)


# --- shots -------------------------------------------------------------------
def ease(t): t = max(0, min(1, t)); return t * t * (3 - 2 * t)


def hero():
    """Two rows of money facing each other: our ledger and the bank's statement. Every pair is the same height but one."""
    world(.004); backdrop(); random.seed(11); q = (pi / 2, 0, 0)
    solid = bundle_mesh(strap_red, strap_red); solid.materials[1] = strap_red
    heights, bad = [6, 11, 8, 13, 9, 11, 21, 15, 24, 18, 27, 20, 30, 24, 33], 5
    for i, n in enumerate(heights):
        y = i * 1.2 + (3.1 if i >= bad else 0) + (1.2 if i > bad else 0)  # open floor in front of the pair that disagrees
        for s in (-1, 1):
            if i % 4 == 2 and i != bad:
                for dx in (-.42, .5): stack(gold_coin if i % 8 == 2 else silver_coin, round(n * (1.9 if dx < 0 else 1.2)), (s * (1.75 + dx), y, 0), .012)
                continue
            total = n + (5 if i == bad else 0)
            for k in range(total):
                red_part = i == bad and s > 0 and k >= n
                add(solid if red_part else plain, None, (s * 1.75 + jitter(.012), y + jitter(.01), .07 + k * .137), (0, 0, jitter(.012)))
    box((.02, 30, .01), material('line', (1, .95, .9), emit=3), (0, 12, .005), bevel=0); yb = bad * 1.2 + 3.1
    for y in (.5, 4.5, 13, 18): area((0, y - .8, 6.4), (0, y, .8), 1.1, 85, (1, .96, .91), .4)
    area((0, yb - 3, 5.6), (0, yb, 1), 1.6, 150, (1, .97, .93), .5); area((2.6, yb - 2.4, 3.6), (1.7, yb, 1.8), .5, 45, (1, .8, .75))
    for s in (-1, 1): area((s * 5.5, yb + 1, 4.4), (s * 1.7, yb + 3, 1.6), 1.4, 150, (.72, .84, 1)); area((s * 4, -4.5, 3), (s * 1.8, .4, .6), .6, 130, (.9, .94, 1))
    cam = camera((0, -5, 1.9), (0, 4, 1.2), 34)
    tall = int(args.size.split('x')[0]) < int(args.size.split('x')[1])  # a wider lens, so both stacks fit on a phone
    def pose(i):
        a = ease(i / (HERO_FRAMES - 1) / .96); at = Vector((0, -5.4 + (yb + 5.4 - 5.6) * a, 1.15 + .15 * a)); cam.location = at
        cam.rotation_euler = (Vector((0, at.y + 7, 2.15 - .7 * a)) - at).to_track_quat('-Z', 'Y').to_euler(); cam.data.lens = (20 if tall else 30) + 2 * a
    return pose


def backdrop(mat=None):
    f = bpy.data.meshes.new('floor'); f.from_pydata([(-20, -20, 0), (20, -20, 0), (20, 20, 0), (-20, 20, 0)], [], [(0, 1, 2, 3)]); return add(f, mat or floor)


def missing():
    world(.004); backdrop(black); glow = material('red light', (1, .01, .01), emit=7)
    for i in range(-4, 7):
        for s in (-1, 1):
            for k in range(3):
                if (i, s) != (0, 1): add(plain, None, (s * .9 + jitter(.008), i * .8, .07 + k * .137), (0, 0, jitter(.012)))
    for dx, dy, sx, sy in ((-.78, 0, .018, .68), (.78, 0, .018, .68), (0, -.34, 1.58, .018), (0, .34, 1.58, .018)): box((sx, sy, .012), glow, (.9 + dx, dy, .01), bevel=0)
    area((-3, 1.5, 2.8), (0, 0, 0), .7, 120, (.86, .93, 1)); area((2.5, -2.4, 1.4), (.6, 0, .2), .5, 26, (1, .87, .76)); camera((.6, -2.75, 3.2), (.62, .12, .12), 48, (.9, -.1, .1), 2.6)


def unexpected():
    world(.004); backdrop(black)
    for x in range(-3, 4):
        for y in range(-7, 8):
            hit = (x, y) == (0, 0); add(marked if hit else plain, None, (x * 1.6 + jitter(.01), y * .7 + jitter(.01), .07 + (.22 if hit else 0)), (jitter(.0) + (.05 if hit else 0), 0, (.16 if hit else 0)))
    for x in range(-3, 4):
        for y in range(-7, 8): add(plain, None, (x * 1.6, y * .7, -.07))
    area((-3.4, 2.2, 2.6), (0, 0, 0), .8, 150, (.86, .93, 1)); area((2.6, -2.5, 1.5), (0, 0, .2), .7, 34, (1, .87, .76)); camera((1.25, -2.9, 2.5), (0, -.02, .12), 52, (0, -.1, .3), 2.4)


def duplicate():
    world(.004); backdrop(black)
    def sheet(loc, rot, mat):
        m = bpy.data.meshes.new('sheet'); b = bmesh.new(); bmesh.ops.create_grid(b, x_segments=40, y_segments=16, size=1); uv = b.loops.layers.uv.new()
        for f in b.faces:
            for l in f.loops: l[uv].uv = ((l.vert.co.x + 1) / 2, (l.vert.co.y + 1) / 2)
        for v in b.verts: a = v.co.x; v.co = (a * .78, v.co.y * .332, .05 * a * a + .012 * math.sin(a * 5))
        b.to_mesh(m); b.free(); return add(m, mat, loc, rot, smooth=True)
    for i in range(9): sheet((jitter(.9), .55 + jitter(.5), -.02 + i * .012), (0, 0, jitter(.9)), note)
    sheet((-.1, .2, .16), (.05, .02, .12), note_red); sheet((.12, -.33, .24), (.05, .0, .04), note_red)
    area((-2.2, 1.6, 2.2), (0, 0, 0), .8, 82, (.9, .95, 1)); area((2, -1.6, .9), (0, 0, .1), .5, 14, (1, .85, .75)); camera((.3, -2.05, 2.05), (.02, -.0, .15), 50, (0, -.2, .2), 4)


def fee():
    world(.004); backdrop()
    root = empty((0, 0, .56), (pi / 2 - .12, 0, -.28)); c = add(gold_coin.copy(), None, (0, 0, 0), (0, 0, 0), root); c.scale = (1.1,) * 3
    cut = add(box_mesh(.9, .9, 1), strap_red, (.75, .5, 0), (0, 0, .5), root); cut.hide_render = True
    b = c.modifiers.new('cut', 'BOOLEAN'); b.object, b.operation, b.solver = cut, 'DIFFERENCE', 'EXACT'
    for i in range(9): o = box((.05 + random.random() * .07, .02, .012), red if i % 2 else gold, (.42 + jitter(.3), -.28 + jitter(.25), .01), (jitter(.3), 0, random.uniform(0, 3)), bevel=.003)
    keep = add(red_slice.copy(), None, (.13, -.02, .0), (0, 0, 0), root); keep.scale = (1.1,) * 3; k = keep.modifiers.new('keep', 'BOOLEAN'); k.object, k.operation, k.solver = cut, 'INTERSECT', 'EXACT'
    stack(silver_coin, 7, (-1.0, 1.1, 0)); stack(silver_coin, 12, (.9, 1.5, 0)); stack(silver_coin, 4, (-1.5, .3, 0))
    area((-1.4, -1.8, 2), (0, 0, .5), 1, 75, (1, .97, .92)); area((2.2, .6, 1.4), (0, 0, .5), .5, 50, (.8, .9, 1)); area((0, -2.5, .5), (0, 0, .5), 1.2, 9); camera((.15, -2.35, .85), (.05, 0, .52), 50, (0, -.05, .55), 3.5)


def amount():
    world(.004); backdrop()
    random.seed(3); stack(gold_coin, 14, (-.58, 0, 0), .012); stack(gold_coin, 11, (.58, 0, 0), .012)
    for i in range(3): o = add(red_coin, None, (.58 + jitter(.008), 0, .087 * (11.5 + i)), (0, 0, i))
    for x, y, n in ((-1.9, 1.3, 9), (-.9, 1.9, 17), (.6, 1.8, 6), (1.8, 1.5, 13), (2.6, 2.4, 20), (-2.8, 2.3, 15)): stack(silver_coin, n, (x, y, 0))
    area((-1.8, -2.4, 2.6), (0, 0, .7), 1.1, 120, (1, .97, .93)); area((2.8, .8, 2), (.3, 0, .8), .6, 80, (.8, .9, 1)); camera((.5, -3.3, 1.75), (0, 0, .66), 50, (.3, -.4, .9), 3)


def date():
    world(.004); box((5, .2, 5), dark, (0, .2, 0), bevel=.02); q = (pi / 2, 0, 0)
    box((3.2, .1, 1.5), steel, (0, .07, 0), bevel=.05)
    for i, (x, h) in enumerate(((-.98, .9), (0, 2.1), (.98, .9))):
        bad = i == 1; add(lathe([(.46, -.06), (.46, .05), (.44, .07), (.405, .07), (.395, .03)]), red if bad else chrome, (x, 0, 0), q)
        m = lathe([(0, .0), (.4, .0)], 96); u = m.uv_layers.new()
        for l in m.loops: v = m.vertices[l.vertex_index].co; u.data[l.index].uv = (v.x / .8 + .5, v.y / .8 + .5)
        add(m, dial_face, (x, -.02, 0), q)
        for ang, length, mat in ((h, .3, red if bad else black),) + (((.9, .3, black),) if bad else ()):
            box((.02, .012, length), mat, (x + math.sin(ang) * length / 2, -.05, math.cos(ang) * length / 2), (0, ang, 0), bevel=.002)
        cyl(.03, .04, red if bad else chrome, (x, -.05, 0), q)
    for sx in (-1.5, 1.5):
        for sz in (-.64, .64): cyl(.045, .05, chrome, (sx, -.0, sz), q)
    area((-1.8, -2, 2.2), (0, 0, 0), .8, 46, (.9, .95, 1)); area((2, -1.3, -.6), (0, 0, 0), .5, 14, (1, .85, .75)); camera((.85, -1.9, .42), (.1, 0, -.0), 50, (0, -.05, 0), 3)


def pairs():
    world(.004); backdrop(black)
    for i in range(-5, 7):
        for s in (-1, 1): add(plain, None, (s * .83, i * .78, .07), (0, 0, jitter(.01))); add(plain, None, (s * .83, i * .78, .205), (0, 0, jitter(.02)))
    for s in (-1, 1): add(marked, None, (s * .83, 0, .34), (0, 0, jitter(.02)))
    area((-3, 1.5, 2.5), (0, 0, 0), .7, 120, (.86, .93, 1)); area((2.5, -2, 1.2), (0, 0, .2), .5, 26, (1, .87, .76)); camera((0, -3.2, 2), (0, .1, .2), 50, (0, -.3, .35), 2.6)


def keys():
    world(.004); box((5, .2, 5), dark, (0, .15, 0), bevel=.02); q = (pi / 2, 0, 0)
    box((1.7, .08, .95), steel, (0, .03, 0), bevel=.03)
    for x, mat, turn in ((-.4, chrome, .0), (.4, red, -.5)):
        add(lathe([(0, .05), (.17, .05), (.2, .02), (.2, -.05)]), chrome, (x, 0, 0), q); k = empty((x, -.06, 0), (0, turn, 0))
        cyl(.035, .36, mat, (0, -.16, 0), q, k); cyl(.055, .04, mat, (0, -.2, 0), q, k); torus(.13, .034, mat, (0, -.47, 0), (0, pi / 2, 0), k); box((.035, .1, .11), mat, (0, -.32, 0), parent=k)
    for sx in (-.75, .75):
        for sz in (-.38, .38): cyl(.035, .05, chrome, (sx, -.01, sz), q)
    area((-1.6, -1.6, 1.8), (0, 0, 0), .6, 30, (.9, .95, 1)); area((1.8, -1.2, .4), (0, 0, 0), .5, 20, (1, .9, .82)); area((0, -3, .6), (0, 0, 0), 1.6, 26); camera((1.15, -2.35, .75), (.05, -.2, -.02), 50, (.3, -.4, 0), 3.2)


def scale():
    """A balance, perfectly level: notes on one side, coins on the other."""
    world(.004); backdrop(); q = (pi / 2, 0, 0); top = 2.15
    add(lathe([(0, 0), (.62, 0), (.62, .05), (.56, .1), (.3, .14), (.1, .24), (.055, .4), (.05, 1.1), (.075, 1.16), (.05, 1.22), (.04, top), (.07, top + .05), (.03, top + .12), (0, top + .2)]), gold, (0, 0, 0))
    cyl(.1, .09, red, (0, 0, top - .06), q, edge=.02); box((2.5, .05, .07), gold, (0, 0, top - .06), bevel=.02)
    for s in (-1, 1):
        x = s * 1.22; cyl(.045, .08, gold, (x, 0, top - .06), q); add(lathe([(0, 0), (.5, .01), (.62, .07), (.64, .09), (.61, .09), (.49, .03), (0, .02)]), gold, (x, 0, .78))
        for i in range(3):
            a = tau * i / 3 + pi / 2; foot = Vector((x + .6 * math.cos(a), .6 * math.sin(a), .87)); head = Vector((x, 0, top - .1)); d = head - foot
            o = cyl(.007, d.length, gold, (foot + head) / 2); o.rotation_euler = d.to_track_quat('Z', 'Y').to_euler()
    for k in range(4): o = add(plain, None, (-1.22, 0, .8 + .045 + k * .083), (0, 0, .2 + jitter(.03))); o.scale = (.6,) * 3
    for dx, dy, n in ((-.2, .06, 6), (.17, .14, 8), (.06, -.22, 4)):
        for k in range(n): o = add(gold_coin, None, (1.22 + dx + jitter(.006), dy, .8 + .016 + k * .032), (0, 0, k)); o.scale = (.36,) * 3
    area((-2.2, -2.4, 3.6), (0, 0, 1.2), .9, 130, (1, .97, .93)); area((3, .8, 2.6), (0, 0, 1.2), .7, 110, (.8, .9, 1)); area((0, -4, 1.2), (0, 0, 1.2), 1.6, 30); camera((.8, -7.1, 1.8), (0, 0, 1.2), 50, (0, -.2, 1.2), 4)


SHOTS = dict(hero=hero, missing=missing, unexpected=unexpected, duplicate=duplicate, fee=fee, amount=amount, date=date, pairs=pairs, keys=keys, scale=scale)
pose = SHOTS[args.shot]()

r = scene.render; r.engine = 'CYCLES'; scene.cycles.device = 'CPU'
r.resolution_x, r.resolution_y = map(int, args.size.split('x')); r.use_persistent_data = True
scene.cycles.samples = args.samples; scene.cycles.use_denoising = True; scene.cycles.denoiser = 'OPENIMAGEDENOISE'
scene.cycles.max_bounces = 6; scene.cycles.caustics_reflective = scene.cycles.caustics_refractive = False; scene.cycles.sample_clamp_indirect = 4
scene.view_settings.view_transform = 'AgX'; scene.view_settings.look = 'AgX - Medium High Contrast'; scene.view_settings.exposure = .35
r.image_settings.file_format = 'PNG'
if args.shot == 'hero':
    a, b, step = map(int, args.frames.split(':'))
    for i in range(a, b, step):
        pose(i); r.filepath = f'{args.out}/{args.shot}-{i:03d}.png'; bpy.ops.render.render(write_still=True)
else:
    r.filepath = f'{args.out}/{args.shot}.png'; bpy.ops.render.render(write_still=True)
