import base64
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC_LOGO = ROOT / "public" / "images" / "taj-logo.png"
PUBLIC_DIR = ROOT / "public"
RES_DIR = ROOT / "android-customer-twa" / "app" / "src" / "main" / "res"

# Royal maroon palette inspired by the SMM Taj Imperia medallion card (#341320 base)
BG_MAROON_BASE = (52, 19, 32, 255)      # #341320 (matches theme-color & outer maroon)
RING_MAROON_OUTER = (67, 26, 41, 255)   # #431A29 (outer concentric medallion ring)
RING_MAROON_INNER = (79, 32, 49, 255)   # #4F2031 (inner concentric medallion circle)
GOLD_RIM = (212, 170, 94, 165)          # #D4AA5E subtle gold rim


def load_clean_crest() -> Image.Image:
    raw = Image.open(SRC_LOGO).convert("RGBA")
    # Crop tightly around the crest center (257, 257), clearing faint corner noise
    crop_box = (16, 16, 498, 498)
    crest = raw.crop(crop_box)
    r, g, b, a = crest.split()
    a = a.point(lambda p: 0 if p <= 10 else p)
    return Image.merge("RGBA", (r, g, b, a))


def render_maroon_medallion(
    canvas_size: int,
    outer_ring_ratio: float,
    inner_circle_ratio: float,
    art_ratio: float,
    crest: Image.Image,
    transparent_base: bool = False,
) -> Image.Image:
    # 4x supersample for smooth anti-aliased concentric rings
    ss = canvas_size * 4
    base_color = (0, 0, 0, 0) if transparent_base else BG_MAROON_BASE
    canvas = Image.new("RGBA", (ss, ss), base_color)
    draw = ImageDraw.Draw(canvas)

    def draw_circle(ratio: float, color) -> None:
        if ratio <= 0:
            return
        d = round(ss * ratio)
        pad = (ss - d) // 2
        draw.ellipse((pad, pad, pad + d, pad + d), fill=color)

    draw_circle(outer_ring_ratio, RING_MAROON_OUTER)
    draw_circle(inner_circle_ratio, RING_MAROON_INNER)

    art_size = max(1, round(ss * art_ratio))
    scaled = crest.resize((art_size, art_size), Image.Resampling.LANCZOS)
    offset = (ss - art_size) // 2
    canvas.paste(scaled, (offset, offset), scaled)
    return canvas.resize((canvas_size, canvas_size), Image.Resampling.LANCZOS)


def render_circular_badge(size: int, crest: Image.Image) -> Image.Image:
    ss = size * 4
    square = render_maroon_medallion(
        ss,
        outer_ring_ratio=0.98,
        inner_circle_ratio=0.84,
        art_ratio=0.74,
        crest=crest,
    )
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    pad = max(2, ss // 64)
    draw.ellipse((pad, pad, ss - pad, ss - pad), fill=255)

    ring_draw = ImageDraw.Draw(square)
    ring_w = max(2, ss // 48)
    ring_draw.ellipse((pad, pad, ss - pad, ss - pad), outline=GOLD_RIM, width=ring_w)

    badge = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    badge.paste(square, (0, 0), mask)
    return badge.resize((size, size), Image.Resampling.LANCZOS)


def render_rounded_tile(size: int, crest: Image.Image) -> Image.Image:
    ss = size * 4
    square = render_maroon_medallion(
        ss,
        outer_ring_ratio=0.90,
        inner_circle_ratio=0.76,
        art_ratio=0.68,
        crest=crest,
    )
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    radius = round(ss * 0.22)
    draw.rounded_rectangle((0, 0, ss - 1, ss - 1), radius=radius, fill=255)
    tile = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    tile.paste(square, (0, 0), mask)
    return tile.resize((size, size), Image.Resampling.LANCZOS)


def write_embedded_svg(png_path: Path, svg_path: Path, size: int) -> None:
    b64 = base64.b64encode(png_path.read_bytes()).decode("utf-8")
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" '
        f'width="{size}" height="{size}">\n'
        f'  <image width="{size}" height="{size}" href="data:image/png;base64,{b64}"/>\n'
        f'</svg>\n'
    )
    svg_path.write_text(svg, encoding="utf-8")


def main() -> None:
    crest = load_clean_crest()

    # 1. PWA standard icons (Play Store / Chrome / install prompt)
    icon_512 = render_maroon_medallion(512, 0.90, 0.76, 0.68, crest)
    icon_512.save(PUBLIC_DIR / "icon-512.png", format="PNG", optimize=True)

    icon_192 = render_maroon_medallion(192, 0.90, 0.76, 0.68, crest)
    icon_192.save(PUBLIC_DIR / "icon-192.png", format="PNG", optimize=True)

    # Maskable icons: concentric circles + crest fit cleanly inside Android adaptive safe zone
    mask_512 = render_maroon_medallion(512, 0.78, 0.64, 0.56, crest)
    mask_512.save(PUBLIC_DIR / "icon-maskable-512.png", format="PNG", optimize=True)

    mask_192 = render_maroon_medallion(192, 0.78, 0.64, 0.56, crest)
    mask_192.save(PUBLIC_DIR / "icon-maskable-192.png", format="PNG", optimize=True)

    write_embedded_svg(PUBLIC_DIR / "icon-192.png", PUBLIC_DIR / "icon-192.svg", 192)
    write_embedded_svg(PUBLIC_DIR / "icon-512.png", PUBLIC_DIR / "icon-512.svg", 512)

    # 2. Apple touch icon & browser favicons
    apple_180 = render_maroon_medallion(180, 0.88, 0.74, 0.66, crest)
    apple_180.save(PUBLIC_DIR / "apple-touch-icon.png", format="PNG", optimize=True)

    fav_32 = render_circular_badge(32, crest)
    fav_32.save(PUBLIC_DIR / "favicon-32x32.png", format="PNG", optimize=True)

    fav_16 = render_circular_badge(16, crest)
    fav_16.save(PUBLIC_DIR / "favicon-16x16.png", format="PNG", optimize=True)

    fav_48 = render_circular_badge(48, crest)
    fav_48.save(PUBLIC_DIR / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])

    # 3. Android TWA adaptive foreground, splash & legacy mipmaps
    (RES_DIR / "drawable").mkdir(parents=True, exist_ok=True)
    # Adaptive foreground renders concentric maroon medallion circles + crest on transparent base
    # so ic_launcher_background (#341320) seamlessly fills the outer bleed area across all launcher shapes
    portal_fg = render_maroon_medallion(512, 0.78, 0.63, 0.55, crest, transparent_base=True)
    portal_fg.save(RES_DIR / "drawable" / "portal_logo.png", format="PNG", optimize=True)

    splash_512 = render_maroon_medallion(512, 0.90, 0.75, 0.66, crest)
    splash_512.save(RES_DIR / "drawable" / "splash.png", format="PNG", optimize=True)

    densities = {
        "mipmap-mdpi": 48,
        "mipmap-hdpi": 72,
        "mipmap-xhdpi": 96,
        "mipmap-xxhdpi": 144,
        "mipmap-xxxhdpi": 192,
    }
    for folder, px in densities.items():
        out_dir = RES_DIR / folder
        out_dir.mkdir(parents=True, exist_ok=True)
        render_rounded_tile(px, crest).save(out_dir / "ic_launcher.png", format="PNG", optimize=True)
        render_circular_badge(px, crest).save(out_dir / "ic_launcher_round.png", format="PNG", optimize=True)

    print("Generated all SMM Taj Imperia maroon medallion icons successfully.")


if __name__ == "__main__":
    main()
