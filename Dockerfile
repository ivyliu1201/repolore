FROM python:3.13-slim@sha256:e48f59cdba69a3cbd9ed2cf0f348d90d45a8d350d98134cf1070bc106ee9ed90

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CODEX_HOME=/home/agent/.codex

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ripgrep ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY pyproject.toml ./
# Keep /data as the default without masking a runtime override with ENV REPOLORE_DATA_DIR.
RUN python -c "import subprocess,sys,tomllib; p=tomllib.load(open('pyproject.toml','rb'))['project']; subprocess.check_call([sys.executable,'-m','pip','install','--no-cache-dir',*p['dependencies'],*p['optional-dependencies']['test']])" \
    && python -c "from pathlib import Path; from codex_cli_bin import bundled_codex_path; Path('/usr/local/bin/codex').symlink_to(bundled_codex_path())" \
    && useradd --create-home --uid 1000 agent \
    && mkdir -p /data /home/agent/.codex \
    && ln -s /data /home/agent/.repolore \
    && chown -R agent:agent /data /home/agent/.codex

COPY app ./app
COPY tests ./tests
COPY prompts ./prompts
COPY config ./config
COPY web ./web
RUN git config --system --add safe.directory /repository
USER agent
ENTRYPOINT ["python", "-m", "app.main"]
