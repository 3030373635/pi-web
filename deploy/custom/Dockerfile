# syntax=docker/dockerfile:1
# 基础镜像由 Compose 的构建参数传入；单独构建时必须显式提供。
ARG PI_WEB_BASE_IMAGE

# Python 3.12 与离线包共用锁文件，独立安装，更新应用镜像时可复用这一阶段。
FROM python:3.12-slim-bookworm AS python-runtime
COPY scripts/python/requirements.lock /opt/pi-web/requirements.lock
RUN --mount=type=cache,target=/root/.cache/pip \
    python3 -m venv /opt/python \
    && /opt/python/bin/python3 -m pip install \
        --require-hashes --only-binary=:all: --no-compile \
        --requirement /opt/pi-web/requirements.lock

# 继承上游已编译的应用及启动配置，不复制或重新构建本地应用源码。
FROM ${PI_WEB_BASE_IMAGE} AS runtime
ARG TARGETARCH
USER root
ENV HOME=/root \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/opt/python/bin:${PATH}"

# Python 标准库的动态库需与复制过来的解释器一同提供，两个基础镜像均使用 Debian 12。
# apt 下载缓存按架构隔离；缓存挂载不会进入最终镜像。
RUN --mount=type=cache,id=pi-web-apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=pi-web-apt-lib-${TARGETARCH},target=/var/lib/apt,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        libreoffice fonts-noto-cjk fonts-liberation \
        libbz2-1.0 libcrypt1 libdb5.3 libexpat1 libffi8 libgdbm6 libgdbm-compat4 liblzma5 \
        libncursesw6 libnsl2 libreadline8 libsqlite3-0 libssl3 libtinfo6 libtirpc3 libuuid1 zlib1g

# 默认安装 latest；显式版本参数可独立刷新 CLI 和浏览器层。
ARG PLAYWRIGHT_CLI_VERSION=latest
RUN --mount=type=cache,target=/root/.npm \
    npm install -g "@playwright/cli@${PLAYWRIGHT_CLI_VERSION}" --no-audit --no-fund
RUN --mount=type=cache,id=pi-web-apt-cache-${TARGETARCH},target=/var/cache/apt,sharing=locked \
    --mount=type=cache,id=pi-web-apt-lib-${TARGETARCH},target=/var/lib/apt,sharing=locked \
    DEBIAN_FRONTEND=noninteractive playwright-cli install-browser chromium --with-deps \
    && chmod -R a+rX /opt/playwright-browsers

# 合并 Python 的独立目录，保留上游的 node、npm 和应用文件。
# Python 包放在最后复制，修改锁文件不会触发浏览器重新安装。
COPY --from=python-runtime /usr/local /usr/local
COPY --from=python-runtime /opt/python /opt/python
COPY --from=python-runtime /opt/pi-web/requirements.lock /opt/pi-web/requirements.lock
RUN ldconfig \
    && printf '%s\n' 'export PATH="/opt/python/bin:$PATH"' > /etc/profile.d/pi-web-python.sh

# 安装完成后恢复上游运行用户，避免 root 缓存在普通用户 HOME 中造成权限错误。
ENV HOME=/home/node
USER node
