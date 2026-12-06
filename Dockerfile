# 零依赖 Node.js 应用：不需要 npm install / 构建
FROM node:22-alpine

WORKDIR /app

# 只复制运行所需文件
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
COPY PRD.md README.md ./

# 容器内必须监听 0.0.0.0
ENV HOST=0.0.0.0
ENV PORT=8787
ENV DATA_FILE=/app/data/db.json

EXPOSE 8787

# 数据目录（JSON 文件 + 附件 + 助手会话）
VOLUME ["/app/data"]

CMD ["node", "server.js"]
