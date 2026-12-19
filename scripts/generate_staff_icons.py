"""Generate adaptive launcher icons, splash artwork, and synthesized WAV alarm tones for android-staff."""

from pathlib import Path
import math
import struct
import wave
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC_LOGO = ROOT / "public" / "images" / "taj-logo.png"
APP_RES = ROOT / "android-staff" / "app" / "src"


def load_clean_crest() -> Image.Image:
    raw = Image.open(SRC_LOGO).convert("RGBA")
    crop_box = (16, 16, 498, 498)
    crest = raw.crop(crop_box)
    r, g, b, a = crest.split()
    a = a.point(lambda p: 0 if p <= 10 else p)
    return Image.merge("RGBA", (r, g, b, a))


def render_medallion(
    size: int,
    crest: Image.Image,
    bg_color: tuple[int, int, int, int],
    ring_outer: tuple[int, int, int, int],
    ring_inner: tuple[int, int, int, int],
    rim_color: tuple[int, int, int, int],
    badge_color: tuple[int, int, int, int],
    role: str,
    transparent_base: bool = False,
    outer_ratio: float = 0.88,
    inner_ratio: float = 0.74,
    art_ratio: float = 0.56,
) -> Image.Image:
    ss = size * 4
    base = (0, 0, 0, 0) if transparent_base else bg_color
    canvas = Image.new("RGBA", (ss, ss), base)
    draw = ImageDraw.Draw(canvas)

    def draw_circle(ratio: float, fill_col, outline_col=None, width=0) -> None:
        d = round(ss * ratio)
        pad = (ss - d) // 2
        draw.ellipse((pad, pad, pad + d, pad + d), fill=fill_col, outline=outline_col, width=width)

    draw_circle(outer_ratio, ring_outer, outline_col=rim_color, width=max(2, ss // 64))
    draw_circle(inner_ratio, ring_inner)

    art_size = max(1, round(ss * art_ratio))
    scaled = crest.resize((art_size, art_size), Image.Resampling.LANCZOS)
    offset = (ss - art_size) // 2
    canvas.paste(scaled, (offset, offset), scaled)

    # Distinct role corner emblem inside adaptive safe zone (bottom-right)
    emblem_r = round(ss * 0.105)
    ex = round(ss * 0.72)
    ey = round(ss * 0.72)
    draw.ellipse(
        (ex - emblem_r, ey - emblem_r, ex + emblem_r, ey + emblem_r),
        fill=badge_color,
        outline=(247, 243, 236, 240),
        width=max(2, ss // 72),
    )
    if role == "waiter":
        # Minimal service cloche dome + base line
        dome_w = round(emblem_r * 0.95)
        dome_h = round(emblem_r * 0.55)
        draw.pieslice(
            (ex - dome_w // 2, ey - dome_h // 2 - round(ss * 0.006), ex + dome_w // 2, ey + dome_h // 2 + round(ss * 0.015)),
            180,
            360,
            fill=(47, 59, 31, 255),
        )
        line_y = ey + round(emblem_r * 0.24)
        draw.line(
            (ex - dome_w // 2 - round(ss * 0.006), line_y, ex + dome_w // 2 + round(ss * 0.006), line_y),
            fill=(47, 59, 31, 255),
            width=max(2, ss // 85),
        )
    else:
        # Minimal kitchen flame/diamond mark
        pts = [
            (ex, ey - round(emblem_r * 0.52)),
            (ex + round(emblem_r * 0.36), ey + round(emblem_r * 0.08)),
            (ex, ey + round(emblem_r * 0.48)),
            (ex - round(emblem_r * 0.36), ey + round(emblem_r * 0.08)),
        ]
        draw.polygon(pts, fill=(255, 255, 255, 255))

    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def apply_rounded_mask(img: Image.Image) -> Image.Image:
    ss = img.width * 2
    hi = img.resize((ss, ss), Image.Resampling.LANCZOS)
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((0, 0, ss - 1, ss - 1), radius=round(ss * 0.22), fill=255)
    out = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    out.paste(hi, (0, 0), mask)
    return out.resize((img.width, img.height), Image.Resampling.LANCZOS)


def apply_circle_mask(img: Image.Image) -> Image.Image:
    ss = img.width * 2
    hi = img.resize((ss, ss), Image.Resampling.LANCZOS)
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    pad = max(2, ss // 64)
    draw.ellipse((pad, pad, ss - pad, ss - pad), fill=255)
    out = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    out.paste(hi, (0, 0), mask)
    return out.resize((img.width, img.height), Image.Resampling.LANCZOS)


def generate_flavor_icons(crest: Image.Image) -> None:
    flavors = {
        "waiter": {
            "bg": (47, 59, 31, 255),          # #2F3B1F SMM Olive Gold Deep
            "outer": (62, 78, 41, 255),       # #3E4E29
            "inner": (74, 92, 50, 255),       # #4A5C32
            "rim": (212, 170, 94, 230),       # #D4AA5E
            "badge": (217, 249, 59, 255),     # #D9F93B crisp lime-gold
        },
        "kitchenIn": {
            "bg": (52, 19, 32, 255),          # #341320 Royal Maroon
            "outer": (74, 27, 45, 255),       # #4A1B2D
            "inner": (92, 35, 56, 255),       # #5C2338
            "rim": (245, 158, 11, 235),       # #F59E0B warm amber
            "badge": (230, 107, 80, 255),     # #E66B50 warm kitchen flame coral
        },
    }
    densities = {
        "mipmap-mdpi": 48,
        "mipmap-hdpi": 72,
        "mipmap-xhdpi": 96,
        "mipmap-xxhdpi": 144,
        "mipmap-xxxhdpi": 192,
    }

    for flavor, pal in flavors.items():
        res_dir = APP_RES / flavor / "res"
        (res_dir / "drawable-nodpi").mkdir(parents=True, exist_ok=True)
        fg = render_medallion(
            432,
            crest,
            pal["bg"],
            pal["outer"],
            pal["inner"],
            pal["rim"],
            pal["badge"],
            role=flavor,
            transparent_base=True,
            outer_ratio=0.70,
            inner_ratio=0.58,
            art_ratio=0.45,
        )
        fg.save(res_dir / "drawable-nodpi" / "ic_launcher_foreground_img.png", format="PNG", optimize=True)

        splash = render_medallion(
            512,
            crest,
            pal["bg"],
            pal["outer"],
            pal["inner"],
            pal["rim"],
            pal["badge"],
            role=flavor,
            transparent_base=True,
            outer_ratio=0.78,
            inner_ratio=0.64,
            art_ratio=0.52,
        )
        splash.save(res_dir / "drawable-nodpi" / "splash_logo.png", format="PNG", optimize=True)

        for folder, px in densities.items():
            out_dir = res_dir / folder
            out_dir.mkdir(parents=True, exist_ok=True)
            base_icon = render_medallion(
                px,
                crest,
                pal["bg"],
                pal["outer"],
                pal["inner"],
                pal["rim"],
                pal["badge"],
                role=flavor,
                transparent_base=False,
                outer_ratio=0.92,
                inner_ratio=0.78,
                art_ratio=0.62,
            )
            apply_rounded_mask(base_icon).save(out_dir / "ic_launcher.png", format="PNG", optimize=True)
            apply_circle_mask(base_icon).save(out_dir / "ic_launcher_round.png", format="PNG", optimize=True)


def write_wav_samples(path: Path, samples: list[float], sample_rate: int = 22050) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for s in samples:
            clamped = max(-0.98, min(0.98, s))
            frames.extend(struct.pack("<h", int(clamped * 32767)))
        wf.writeframes(bytes(frames))


def synth_note(
    freq: float,
    dur_s: float,
    sample_rate: int = 22050,
    amp: float = 0.5,
    mode: str = "bell",
) -> list[float]:
    n = int(dur_s * sample_rate)
    attack = max(1, int(0.012 * sample_rate))
    release = max(1, int(0.04 * sample_rate))
    out: list[float] = []
    for i in range(n):
        t = i / sample_rate
        env = 1.0
        if i < attack:
            env = i / attack
        elif i > n - release:
            env = max(0.0, (n - i) / release)
        if mode == "bell":
            decay = math.exp(-4.2 * t)
            val = (
                0.70 * math.sin(2.0 * math.pi * freq * t)
                + 0.22 * math.sin(2.0 * math.pi * (freq * 2.0) * t)
                + 0.08 * math.sin(2.0 * math.pi * (freq * 3.0) * t)
            ) * decay
        else:
            # Buzzer / urgent saw-harmonic pulse
            val = (
                0.58 * math.sin(2.0 * math.pi * freq * t)
                + 0.26 * math.sin(2.0 * math.pi * (freq * 2.0) * t)
                + 0.16 * math.sin(2.0 * math.pi * (freq * 3.0) * t)
            )
        out.append(amp * env * val)
    return out


def silence(dur_s: float, sample_rate: int = 22050) -> list[float]:
    return [0.0] * int(dur_s * sample_rate)


def generate_alarm_wavs() -> None:
    raw_dir = APP_RES / "main" / "res" / "raw"

    # 1. alarm_ticket.wav: Bright ascending POS triple-chime (new kitchen ticket)
    ticket = (
        synth_note(659.25, 0.16, amp=0.58, mode="bell")
        + synth_note(830.61, 0.16, amp=0.60, mode="bell")
        + synth_note(987.77, 0.18, amp=0.64, mode="bell")
        + synth_note(1318.51, 0.42, amp=0.72, mode="bell")
        + silence(0.38)
    )
    write_wav_samples(raw_dir / "alarm_ticket.wav", ticket)

    # 2. alarm_cancel.wav: Urgent descending klaxon dual-pulse (cancel / out-of-stock alert)
    cancel = (
        synth_note(660.0, 0.16, amp=0.68, mode="buzz")
        + silence(0.04)
        + synth_note(440.0, 0.22, amp=0.70, mode="buzz")
        + silence(0.14)
        + synth_note(660.0, 0.16, amp=0.68, mode="buzz")
        + silence(0.04)
        + synth_note(392.0, 0.28, amp=0.72, mode="buzz")
        + silence(0.28)
    )
    write_wav_samples(raw_dir / "alarm_cancel.wav", cancel)

    # 3. alarm_ready.wav: Crisp double chime (waiter food ready / 5-min reminder)
    ready = (
        synth_note(880.0, 0.20, amp=0.62, mode="bell")
        + silence(0.05)
        + synth_note(1174.66, 0.34, amp=0.70, mode="bell")
        + silence(0.45)
    )
    write_wav_samples(raw_dir / "alarm_ready.wav", ready)


def main() -> None:
    crest = load_clean_crest()
    generate_flavor_icons(crest)
    generate_alarm_wavs()
    print("Generated staff icons (waiter, kitchenIn) and alarm WAV tones successfully.")


if __name__ == "__main__":
    main()
