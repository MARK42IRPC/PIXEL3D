# 工程文件格式（.pixel3d.json）

v0.1 使用单文件 JSON；v0.2 起改为 zip 容器（`.pixel3d`），JSON 作为 manifest。

## 结构

```json
{
  "format": "pixel3d",
  "version": 1,
  "name": "untitled",
  "createdAt": "2026-11-01T00:00:00.000Z",
  "settings": { "voxelSizeMm": 1 },
  "materials": [
    {
      "id": 1,
      "name": "石灰岩",
      "baseColor": "#8a8f98",
      "metallic": 0,
      "roughness": 0.85,
      "emissive": "#000000",
      "emissiveIntensity": 0,
      "randomization": {
        "hue": 0,
        "saturation": 0,
        "value": 0,
        "metallic": 0,
        "roughness": 0,
        "emissive": 0
      }
    }
  ],
  "hotbar": { "slots": [1, 2, 3, 4, 5, 6, 7, 8, 9], "active": 0 },
  "chunks": [
    {
      "c": [0, 0, 0],
      "encoding": "u8-base64",
      "data": "AAAA..."
    }
  ]
}
```

## 约定

- `chunks[].data` 是 32³ = 32768 字节的 base64；索引顺序 `x + 32 * (y + 32 * z)`。
- 材质 ID 0 表示空气；数组下标即 ID，导出时按 `id` 查表。
- `randomization` 的六项均为 0..1 的放置随机化比例，0 表示关闭。旧工程缺少该字段时自动补零，外观与旧版本一致。
- 坐标可为负；`c` 是 chunk 坐标。
- 校验：`format`、`version`、材质数量 ≤ 255、chunk 数量上限（默认 65536）、字符串长度上限。
- 未知字段保留（向前兼容）；未知 `version` 拒绝加载并提示。

## 迁移

- v1 → v2（zip）：manifest 不变，chunk 改为独立 `chunks/x_y_z.bin`，支持增量保存。
- 提供 `migrate(json)` 纯函数与测试夹具。
