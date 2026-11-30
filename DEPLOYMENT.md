# 上传与上线 / Publishing

## 中文

1. 解压 ZIP，打开能同时看到 index.html、README.md、介绍网站、产品网站的那一层。
2. 在 GitHub 仓库的 Code → Add file → Upload files 页面，拖入这一层的全部文件和目录，包含 .nojekyll。点击 Commit changes。
3. 打开 Settings → Pages，选择 Deploy from a branch、main、/(root)，点击 Save。如果上传到其他分支，选择实际分支。
4. 等 Actions 中的 Pages 部署成功，点击 Settings → Pages → Visit site，然后试试仓库首页的两个入口和介绍站的「开始对话」。

两个 README 的在线入口按仓库 cccwww456/Cognify-AI-website- 填写，仓库名末尾有连字符。如果换账号、改仓库名或绑定自定义域名，把两个 README 里的 https://cccwww456.github.io/Cognify-AI-website-/ 换成 Pages 给出的站点根地址。

本地可直接打开根目录 index.html。也可以在根目录运行 `python -m http.server 8000`，打开 <http://localhost:8000/>。

**多人协作**需要单独运行团队服务。安装 Node.js 22.19 或更高版本，在产品网站目录运行 `npm start`，本机打开 <http://127.0.0.1:8787/>。Windows 用户也可以双击该目录里的「启动团队工作台.cmd」。队友通过可访问的团队服务地址加入。公网运行需要能提供 HTTPS 和持久磁盘的 Node.js 主机。

## English

Extract the ZIP. Upload the contents of the folder containing index.html, both Chinese-named site directories and .nojekyll to the repository root. Commit the files. Under Settings → Pages choose Deploy from a branch, the uploaded branch and /(root). Save. When the Pages deployment succeeds in Actions, use Visit site and try both README links and the “开始对话” button.

The two root READMEs target cccwww456/Cognify-AI-website-. Update their Pages URLs if the domain, owner or repository name changes. For a local static preview, open the root HTML file or run `python -m http.server 8000` from the root.

GitHub Pages hosts both static sites. For cross-device collaboration, run `npm start` inside the 产品网站 folder with Node.js 22.19 or later. Share invitations from a team server reachable by your teammates. Public hosting requires HTTPS and persistent storage for the team's database.

[GitHub Pages 官方指南 / Official guide](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
