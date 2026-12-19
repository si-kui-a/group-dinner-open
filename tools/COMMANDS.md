# 10-3301_Group_Dinner_Open_聚餐統計開源版/tools 指令目錄

<!-- make_command_catalog: dirs=.; title=10-3301_Group_Dinner_Open_聚餐統計開源版/tools 指令目錄 -->
本檔由 `make_command_catalog.py` 從各腳本開頭說明自動產生，不要手動編輯；改腳本說明後執行 `python make_command_catalog.py --recheck COMMANDS.md --write`。

| 腳本 | 用途 |
|---|---|
| `build_menu.py` | Build menu-data.js from the venue's markdown menu text. |
| `sync_shared.py` | Keep the logic shared with the original dinner site identical (this repo is the source). |

## 呼叫方式

### `build_menu.py`

```
python tools/build_menu.py PATH_TO_TXT
```

### `sync_shared.py`

```
python tools/sync_shared.py OLD_REPO_DIR            # copy shared files over
python tools/sync_shared.py OLD_REPO_DIR --check    # exit 1 if any shared file differs
```
