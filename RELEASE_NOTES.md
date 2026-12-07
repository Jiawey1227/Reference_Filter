# v0.1.1 — Preview

- Separate score calibration from screening a new list using existing settings.
- Continue reviewing a completed scoring task without downloading and uploading its workbook again.
- Validate imported scored workbooks and restore their saved research scope.
- Show screening decision counts and decision sources; add explanatory Excel header comments.
- Standardize the frontend text in English and clarify step navigation.
- Include task starring, renaming, deletion, and the updated LLM batch size.

## Installation

Download the attached `author-scope-screening-v0.1.1.zip` and extract it. The package includes the built frontend, so Node.js is not required. Python 3.12, a virtual environment, and dependencies from `requirements.txt` are still required. Follow README.md or README.zh-CN.md, then launch with start_web_app.command (macOS) or start_web_app.bat (Windows).

## Known limitation

Unstarring a task whose last processing update was more than seven days ago makes it eligible for automatic deletion on the next task-list refresh. Renaming does not reset that retention timer. Download any results you need before unstarring old tasks.
