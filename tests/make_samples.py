"""生成无个人资料的测试色块、照片和短片。重建短片需要本地 FFmpeg。"""
import os
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw
import pillow_heif


def build(folder):
    folder.mkdir(parents=True, exist_ok=True)
    pillow_heif.register_heif_opener()
    for i, size in enumerate([(256, 256), (720, 288)]):
        w, h = size
        sample = Image.new("RGB", size, "#ecf7e6")
        draw = ImageDraw.Draw(sample)
        for j, color in enumerate(["#377960", "#85bb87", "#f3d993", "#519ca3"]):
            draw.ellipse((j*w//5, j*h//5, (j+2)*w//5, (j+2)*h//5), fill=color)
        sample.save(folder / f"pattern-{i}.png")
    sample = Image.new("RGB", (96, 128), "#53856a")
    ImageDraw.Draw(sample).rectangle((8, 8, 88, 72), fill="#def6b0")
    sample.save(folder / "photo.heic", "HEIF", quality=87)
    subprocess.run([os.getenv("FFMPEG", "ffmpeg"), "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=size=180x320:rate=10:duration=2", "-an", "-c:v", "libx264", "-crf", "34",
                    "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(folder / "clip.mp4")], check=True)


if __name__ == "__main__":
    build(Path(os.environ.get("SOY_TEST_FIXTURES", Path(__file__).parent / "fixtures")))
