"""Standalone launcher; persistent data lives outside the bundled application."""
import multiprocessing
import os
from pathlib import Path
import socket
import sys
import threading
import time
import urllib.request
import webbrowser


def smoke_worker(directory):
    import pandas as pd
    import keyring.backends.Windows
    from main import qwen_ai_score_ref_column
    from screening import write_screening_excel
    frame = pd.DataFrame({"Email": ["test@example.invalid"], "Article": ["Smoke test"], "score": [.3]})
    write_screening_excel(frame, str(Path(directory) / "smoke.xlsx"))


def self_test():
    import tempfile
    from fastapi.testclient import TestClient
    original_directory = Path.cwd()
    with tempfile.TemporaryDirectory() as directory:
        os.chdir(directory)
        from backend.app import app
        client = TestClient(app)
        page = client.get("/")
        assert page.status_code == 200 and 'id="root"' in page.text
        assert client.get("/api/provider").status_code == 200
        process = multiprocessing.get_context("spawn").Process(target=smoke_worker, args=(directory,))
        process.start()
        process.join(90)
        if process.is_alive():
            process.kill()
            process.join()
            raise RuntimeError("Bundled worker timed out")
        os.chdir(original_directory)
        assert process.exitcode == 0 and (Path(directory) / "smoke.xlsx").exists()
    print("Standalone smoke test passed", flush=True)


def launch():
    data_dir = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "AuthorScopeScreening"
    data_dir.mkdir(parents=True, exist_ok=True)
    os.chdir(data_dir)
    from backend.app import app
    import uvicorn

    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        listener.bind(("127.0.0.1", 8000))
    except OSError:
        listener.bind(("127.0.0.1", 0))
    listener.listen(128)
    port = listener.getsockname()[1]
    url = f"http://127.0.0.1:{port}"

    def open_when_ready():
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(120):
            try:
                with opener.open(url + "/api/provider", timeout=1) as response:
                    if response.status == 200:
                        webbrowser.open(url)
                        return
            except OSError:
                time.sleep(.5)

    print(f"Opening {url}\nData folder: {data_dir}\nKeep this window open while using the app. Close it to stop.", flush=True)
    threading.Thread(target=open_when_ready, daemon=True).start()
    try:
        uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port)).run(sockets=[listener])
    finally:
        listener.close()


if __name__ == "__main__":
    multiprocessing.freeze_support()
    if "--self-test" in sys.argv:
        self_test()
    else:
        try:
            launch()
        except Exception:
            import traceback
            traceback.print_exc()
            input("Could not start. Press Enter to close...")
            raise SystemExit(1)
