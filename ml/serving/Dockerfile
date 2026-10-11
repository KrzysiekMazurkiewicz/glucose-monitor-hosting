# Podgląd prognozy modelu A (ghml/serve.py) w sieci stosu GlucareHub. Kontekst budowania: katalog ml/ z gita (git archive),
# bez ml/data: pliki modelu (pochodne z danych osoby) montowane w /model tylko do odczytu, nigdy w obrazie.
FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY serving/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
COPY ghml /app/ghml
ENV PYTHONPATH=/app PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 GHML_MODEL_DIR=/model
USER 1000:1000
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s CMD python -c "import urllib.request,sys; urllib.request.urlopen('http://127.0.0.1:8000/zdrowie', timeout=4); sys.exit(0)"
CMD ["python", "-m", "ghml.serve", "--port", "8000"]
