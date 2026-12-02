"""Everything from the environment; nothing about one house is in the code.
The household's rules (GPU power, hours, pauses, location) are set in
Musilient, Settings > Admin > Tasks > Brain, and read from it (settings.py)."""
import os

def env(k, d=""):
    return os.environ.get(k, d)

# The Musilient server as this box reaches it. The default fits the README's
# compose: both containers on host networking on the same machine.
MUSILIENT_URL = env("MUSILIENT_URL", "http://127.0.0.1:8080").rstrip("/")
BRAIN_KEY = env("BRAIN_KEY")                       # same value as Musilient's BRAIN_KEY
DATA_DIR = env("DATA_DIR", "/data")
DEVICE = env("DEVICE", "auto")                    # auto | xpu | cuda | cpu
# Where the listening happens, when Musilient's Location setting is empty:
# weather and local time. Unset = no weather; local time from Musilient.
LAT = float(env("LAT", "nan"))
LON = float(env("LON", "nan"))
TZ = env("TZ", "")
AUDIO_MODEL = env("AUDIO_MODEL", "laion/larger_clap_general")
EMBED_WORKERS = int(env("EMBED_WORKERS", "3"))   # songs decoded at once (each reads ~2 MB from Musilient)
SYNC_EVERY_S = int(env("SYNC_EVERY_S", "300"))
TRAIN_AT_HOUR = int(env("TRAIN_AT_HOUR", "4"))    # nightly retrain, only with a Musilient older than the Brain task
