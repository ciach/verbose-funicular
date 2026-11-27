FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 GARAGE_JOURNAL_PATH=/data/requests.sqlite3
WORKDIR /app
COPY pyproject.toml ./
COPY garage_api ./garage_api
RUN pip install --no-cache-dir . && useradd --uid 10001 --create-home garage && mkdir /data && chown garage:garage /data
USER garage
EXPOSE 8080
CMD ["uvicorn", "garage_api.app:create_app", "--factory", "--host", "0.0.0.0", "--port", "8080", "--workers", "1", "--no-access-log"]
