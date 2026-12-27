FROM docker.io/library/python:3.14-slim-bookworm AS weights
WORKDIR /weights
COPY weights.py .
RUN python -I weights.py

FROM docker.io/library/python:3.14-slim-bookworm
WORKDIR /encoder
COPY requirements.txt .
# pip is only needed here: it does not stay in the image.
RUN pip install --no-cache-dir --only-binary=:all: -r requirements.txt \
 && pip uninstall -y pip && rm -rf /usr/local/lib/python3*/ensurepip
COPY --from=weights /weights/tokenizer.json /weights/model_quantized.onnx ./
COPY worker.py .
USER 65534:65534
RUN ["python", "-I", "-B", "worker.py", "--check"]
CMD ["python", "-I", "-B", "worker.py", "--container"]
