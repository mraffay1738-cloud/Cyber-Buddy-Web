# For a VPS (Hetzner, DigitalOcean...) or any Docker host.
#   docker build -t cyber-buddy .
#   docker run -d --restart unless-stopped -p 8000:8000 --env-file backend/.env cyber-buddy
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv/cyber-buddy

COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend/app backend/app
COPY frontend frontend

RUN useradd --create-home buddy
USER buddy

WORKDIR /srv/cyber-buddy/backend
EXPOSE 8000
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
