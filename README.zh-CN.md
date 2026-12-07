# Author Scope Screening

本地运行的 React + FastAPI 工具，用于根据特刊研究范围初筛文章和学者记录。工具结合向量相似度、人工阈值和大语言模型审核，最终邀请决定仍由编辑作出。

当前目标是发布 `0.1.2` 私有预览版。公开仓库前必须取得组织授权、完成敏感信息审计，并从干净 Git 历史重新发布。

切换仓库可见性前运行：

```bash
./scripts/audit_public_release.sh
```

英文主文档：[README.md](README.md)

## 运行要求

- Python 3.12
- Node.js 24，仅在开发或构建前端时需要
- 阿里云百炼 China (Beijing) 地域的标准按量付费 API Key

Release ZIP 已包含构建后的前端，最终用户使用 Release ZIP 时不需要安装 Node.js。

## 首次安装

macOS / Linux：

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
```

Windows：

```bat
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
```

## 启动

- Windows：双击 `start_web_app.bat`
- macOS：双击 `start_web_app.command`
- 手动启动：`.venv/bin/python -m uvicorn backend.app:app --host 127.0.0.1 --port 8000`

打开 `http://127.0.0.1:8000`。正式运行只需要一个服务和端口。

开发模式仍可使用两个进程：

```bash
source .venv/bin/activate
python -m uvicorn backend.app:app --reload --host 127.0.0.1 --port 8000
```

```bash
cd frontend
npm run dev -- --host 127.0.0.1
```

开发页面地址为 `http://127.0.0.1:5173`。

## API Key

在阿里云百炼创建 China (Beijing) 的标准按量付费 API Key。不要使用 AccessKey 或 Coding Plan 密钥。

API Key 可以只用于当前任务，也可以保存到操作系统凭据存储。密钥不会写入浏览器存储、任务元数据或结果文件。API 调用可能产生费用。

## 输入文件

仅支持 `.xlsx`，单文件最大 `50 MB`，最多 `50,000` 条记录。

| 列名 | 要求 |
|---|---|
| `Email` | 必填，每行非空 |
| `Article` | 必填，每行非空 |
| `Keywords`、`Abstract` | 可选，用于补充研究语义 |
| `Affiliation` | 可选，用于机构关键词高亮 |
| 其他列 | 原样保留，不参与筛选 |

同一时间只允许运行一个任务。

## 推荐流程

1. 选择 **Generate Scores for Calibration** 生成相似度分数。
2. 人工检查分数并设置上下限。
3. 选择第二步，上传第一步下载的评分文件，点击 **Start Processing** 复核中间分数区间的记录。
4. 同一范围处理后续名单时复用已确认的阈值。

如果评分文件包含 `Settings` 工作表，继续 AI 审核时以工作簿中保存的研究范围为准。

## 输出

- `Results`：原始输入列、分数以及最终结论和理由
- `Details`：判断来源、置信度和审计字段
- `Settings`：研究范围、阈值和机构高亮配置

结论标签为 `in scope`、`out of scope`、`need manual check` 或 `not reviewed`。

`scope_confidence` 使用 `high`、`medium`、`low` 或 `judged by score`。

## 本地任务与数据

- 任务保存在 `runtime/jobs/`。
- 任务和结果从最后一次更新时间起保留 7 天。
- 后端重启后，运行中的任务会标记为 `interrupted`，可使用 Retry 从头重新运行。
- 已完成、失败、取消或中断的任务可以从界面删除。
- `runtime/`、`cache/`、输入 Excel 和结果文件不会进入 Git。

## 安全说明

- 工具默认只监听 `127.0.0.1`，不适合直接部署为公网服务。
- 研究文本和研究范围会发送到 DashScope。
- 机构关键词匹配在本地完成。
- 不要提交真实作者名单、API Key、内部课程材料或试讲 PPT。

安全问题报告方式见 [SECURITY.md](SECURITY.md)。

## 测试

```bash
.venv/bin/python -m unittest discover -s tests -v
npm --prefix frontend run build
```

## 许可证

当前尚未添加开源许可证。仓库应保持私有，直到版权和公开发布授权得到确认。计划在授权后使用 MIT License。

## 校准与继续审核

评分完成后，点击“设置阈值并继续审核”，可直接使用该任务的评分文件，无需再次上传。也可通过第二步导入完整评分工作簿，需保留 score 列和保存研究范围的 Settings 工作表。

界面分为“首次使用／校准研究范围”和“使用已有参数筛选新名单”两个场景。首次完成生成分数和继续审核后，可复用已完成审核任务的范围与阈值处理新的名单；导入已有评分文件是校准场景中的次要入口。

评分完成不代表筛选完成。筛选结果区域显示结论及判断来源的数量；优先检查 need manual check，并抽查自动保留和排除的记录。Excel 表头批注提供中文释义。机构绿色高亮仅表示关键词匹配，不影响研究结论。

## Windows 免安装程序

从 Release 下载 `AuthorScopeScreening.exe`，或解压 `windows-x64.zip` 后双击其中的 EXE。无需安装 Python 或 Node.js。等待浏览器自动打开，使用期间保持控制台窗口开启。任务与缓存保存在 `%LOCALAPPDATA%\AuthorScopeScreening`。预览程序未签名。通用源码 ZIP 仍需按前文配置 Python 环境。
