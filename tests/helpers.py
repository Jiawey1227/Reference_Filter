import io

import pandas as pd


def xlsx_bytes(rows=None) -> bytes:
    frame = pd.DataFrame(rows or [{"Email": "author@example.org", "Article": "Example article"}])
    buffer = io.BytesIO()
    frame.to_excel(buffer, index=False)
    return buffer.getvalue()
