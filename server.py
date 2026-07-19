import os
import asyncio

import boto3
from botocore.config import Config
from aiohttp import web
from server import PromptServer

NODE_DIR_NAME = "r2-prompt-loader"
API_PREFIX = f"/{NODE_DIR_NAME}/api"

_clients = {}

def _get_client(endpoint, access_key, secret_key):
    key = f"{endpoint}:{access_key}"
    if key not in _clients:
        _clients[key] = boto3.client(
            "s3",
            endpoint_url=endpoint,
            aws_access_key_id=access_key,
            aws_secret_access_key=secret_key,
            config=Config(signature_version="s3v4"),
            region_name="auto",
        )
    return _clients[key]

def _parse_data(request):
    if request.method == "POST":
        return request.json()
    return request.query

@PromptServer.instance.routes.post(f"{API_PREFIX}/test")
async def test_connection(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        client.list_objects_v2(Bucket=bucket, MaxKeys=1)
        return web.json_response(["OK"])
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f"{API_PREFIX}/list_dirs")
async def list_dirs(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        prefix = data.get("directory", data.get("prefix", ""))
        resp = client.list_objects_v2(Bucket=bucket, Prefix=prefix, Delimiter="/")
        dirs = [p["Prefix"] for p in resp.get("CommonPrefixes", [])]
        return web.json_response(dirs)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f"{API_PREFIX}/list_txt")
async def list_txt(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        prefix = data.get("directory", data.get("prefix", ""))
        resp = client.list_objects_v2(Bucket=bucket, Prefix=prefix)
        files = [obj["Key"] for obj in resp.get("Contents", []) if obj["Key"].endswith(".txt") and obj["Key"] != prefix]
        return web.json_response(files)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f"{API_PREFIX}/list_images")
async def list_images(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        prefix = data.get("directory", data.get("prefix", ""))
        exts = (".png", ".jpg", ".jpeg", ".webp", ".bmp")
        resp = client.list_objects_v2(Bucket=bucket, Prefix=prefix)
        files = [obj["Key"] for obj in resp.get("Contents", [])
                 if obj["Key"].lower().endswith(exts) and obj["Key"] != prefix]
        return web.json_response(files)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

_MIME = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
         "webp": "image/webp", "bmp": "image/bmp"}

def _resize_thumbnail(img_bytes, max_w=200):
    from PIL import Image
    import io
    img = Image.open(io.BytesIO(img_bytes))
    if img.mode in ("RGBA", "P"):
        img = img.convert("RGB")
    w, h = img.size
    if w > max_w:
        new_w = max_w
        new_h = int(h * max_w / w)
        img = img.resize((new_w, new_h), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=80)
    return buf.getvalue()

async def _s3_call(fn, *args, **kwargs):
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, lambda: fn(*args, **kwargs))

@PromptServer.instance.routes.post(f"{API_PREFIX}/get_image")
async def get_image(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        key = data.get("key", "")
        obj = await _s3_call(client.get_object, Bucket=bucket, Key=key)
        img_bytes = await _s3_call(obj["Body"].read)
        ext = os.path.splitext(key)[1].lower().lstrip(".")
        mime = _MIME.get(ext, "image/png")
        return web.Response(body=img_bytes, content_type=mime)
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f"{API_PREFIX}/get_thumbnail")
async def get_thumbnail(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        key = data.get("key", "")
        obj = await _s3_call(client.get_object, Bucket=bucket, Key=key)
        img_bytes = await _s3_call(obj["Body"].read)
        thumb = await _s3_call(_resize_thumbnail, img_bytes)
        return web.Response(body=thumb, content_type="image/jpeg")
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f"{API_PREFIX}/write_txt")
async def write_txt(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        file_key = data.get("file_key", "")
        content = data.get("content", "")
        if not file_key:
            return web.json_response({"error": "file_key is required"}, status=400)
        client.put_object(Bucket=bucket, Key=file_key, Body=content.encode("utf-8"))
        return web.json_response(["OK"])
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f"{API_PREFIX}/delete_txt")
async def delete_txt(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        file_key = data.get("file_key", "")
        if not file_key:
            return web.json_response({"error": "file_key is required"}, status=400)
        client.delete_object(Bucket=bucket, Key=file_key)
        return web.json_response(["OK"])
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)

@PromptServer.instance.routes.post(f"{API_PREFIX}/delete_image")
async def delete_image(request):
    try:
        data = await _parse_data(request)
        client = _get_client(data.get("endpoint"), data.get("access_key"), data.get("secret_key"))
        bucket = data.get("bucket", "z-image-turbo")
        key = data.get("key", "")
        if not key:
            return web.json_response({"error": "key is required"}, status=400)
        client.delete_object(Bucket=bucket, Key=key)
        return web.json_response(["OK"])
    except Exception as e:
        return web.json_response({"error": str(e)}, status=500)
