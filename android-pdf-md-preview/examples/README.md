# Preview smoke test

本段文字应保留 Markdown **加粗**、[链接](https://paseo.sh) 和表格。

| 类型 | 验证目标 |
| --- | --- |
| SVG | CSS、箭头标记、文档相对路径 |
| PNG | 普通位图缩放 |

## SVG 相对路径

![PDF / SVG to Android](./assets/diagram.svg)

## 普通图片

![Raster test](./assets/raster.png)

## 代码中的图片语法不应发起读取

```md
![not a real image](./missing.svg)
```

内联代码 `![also code](./missing.svg)` 也应该保留。

## 文档标签页

[打开 PDF 样例](./preview-demo.pdf)

[打开 SVG 图片标签](./assets/diagram.svg)

| 文档 | 验证目标 |
| --- | --- |
| [PDF](./preview-demo.pdf) | 点击后打开独立标签 |
| [MD](./README.md) | 重复点击聚焦已有标签 |
