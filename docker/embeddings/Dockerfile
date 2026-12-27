FROM docker.io/library/python:3.15-slim-bookworm AS weights
WORKDIR /weights
COPY weights.py .
RUN python -I weights.py

FROM docker.io/library/python:3.15-slim-bookworm
WORKDIR /encoder
COPY requirements.txt .
RUN pip install --no-cache-dir --only-binary=:all: -r requirements.txt
COPY --from=weights /weights/tokenizer.json /weights/model_quantized.onnx ./
COPY worker.py .
USER 65534:65534
CMD ["python", "-I", "-B", "worker.py", "--container"]
