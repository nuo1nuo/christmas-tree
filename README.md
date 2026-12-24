# 圣诞礼物（加密版）

星河粒子圣诞树，内容（照片、祝福语）加密后嵌入页面，输入密码才能看到。没有任何云端依赖，也不能在页面上传照片。

## 重新制作内容

1. 编辑 `private/content.json`（照片用绝对路径；该目录已被 .gitignore 忽略，是明文，不要提交）。
2. 生成加密文件，密码只通过环境变量传入，不会写入任何文件：

   ```bash
   GALAXY_PASSWORD='你的密码' npm run encrypt
   ```

   照片会自动压缩：最长边超过 2560px 或超过 1.2MB 的图，缩到最长边 ≤ 2560px 并以 JPEG 质量 92 重新编码（页面查看时最大只用到 2560px，肉眼看不出差别，体积约为原来的 1/10）；小图保持原样；所有照片都会去掉 EXIF（拍摄地点等）。
   需要完全不压缩时：`GALAXY_LOSSLESS=1 GALAXY_PASSWORD='…' npm run encrypt`。

3. 预览：`npm run dev`；构建：`npm run build`（产物在 `dist/`）。

## 部署到 GitHub Pages

提交时需要包含 `public/content.enc` 和 `public/photos/`（都是密文），不要提交 `private/`。
推送到 `main` 分支后，`.github/workflows` 会自动构建并发布。

## 安全说明

- 加密：PBKDF2-SHA256（60 万轮）派生密钥 + AES-256-GCM。密码错误或文件被改动都无法解密。
- 密文是公开可下载的，别人可以离线反复猜密码，所以密码要足够长、足够随机。
- 密码一旦告诉别人就无法撤回；更换密码需要重新加密并重新部署。
