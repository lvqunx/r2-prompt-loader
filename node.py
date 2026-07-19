import io as io_module
from datetime import datetime

import boto3
import numpy as np
import torch
from botocore.config import Config
from comfy_api.latest import io
from PIL import Image

_clients = {}

class R2PromptLoader(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="R2PromptLoader",
            display_name="R2 Prompt Loader",
            category="R2 Tools",
    description="Read/write text files and browse/upload images from/to Cloudflare R2. "
                "Enter credentials, click '登录', then browse directories and files. "
                "Connect an image node to 'Upload Image' and click '存图' to upload.",
            inputs=[
                io.String.Input("endpoint", display_name="S3 Endpoint",
                    default="https://a8bd0ac71a875091b6a56e195d309516.r2.cloudflarestorage.com"),
                io.String.Input("access_key", display_name="Access Key ID"),
                io.String.Input("secret_key", display_name="Secret Access Key"),
                io.Combo.Input("bucket", options=["z-image-turbo"], display_name="Bucket"),
                io.Combo.Input(
                    "directory",
                    options=["prompts/"],
                    display_name="Directory",
                ),
                io.Combo.Input(
                    "file",
                    options=[],
                    display_name="Text File",
                ),
                io.Combo.Input(
                    "image_file",
                    options=[],
                    display_name="Image File",
                ),
                io.String.Input(
                    "text_to_save",
                    display_name="Text to Save",
                    optional=True,
                ),
                io.String.Input(
                    "save_filename",
                    display_name="Save Filename",
                    default="prompts/new_prompt.txt",
                    optional=True,
                ),
                io.Image.Input(
                    "upload_image",
                    display_name="Upload Image",
                    optional=True,
                ),
            ],
            outputs=[
                io.String.Output("text", display_name="Text"),
                io.Image.Output("image", display_name="Image"),
            ],
        )

    @classmethod
    def validate_inputs(cls, **kwargs) -> bool:
        return True

    @classmethod
    def fingerprint_inputs(cls, **kwargs):
        return hash(tuple(sorted(kwargs.items())))

    @classmethod
    def execute(cls, endpoint=None, access_key=None, secret_key=None,
                bucket="z-image-turbo", directory=None, file=None,
                image_file=None, text_to_save=None, save_filename=None,
                upload_image=None):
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
        client = _clients[key]

        text_out = ""
        image_out = None

        if file:
            try:
                obj = client.get_object(Bucket=bucket, Key=file)
                text_out += obj["Body"].read().decode("utf-8")
            except Exception as e:
                text_out += f"File read error: {e}\n"

        if upload_image is not None:
            try:
                img_np = upload_image.cpu().numpy()
                if img_np.ndim == 4:
                    img_np = img_np[0]
                img_np = (img_np * 255).clip(0, 255).astype(np.uint8)
                pil_img = Image.fromarray(img_np)
                buf = io_module.BytesIO()
                pil_img.save(buf, format="PNG")
                buf.seek(0)
                ts = datetime.now().strftime("%Y%m%d_%H%M%S")
                key = f"images/saved_{ts}.png"
                client.put_object(Bucket=bucket, Key=key, Body=buf.getvalue())
                text_out += f"\nSaved image: {key}"
                img_np_f32 = img_np.astype(np.float32) / 255.0
                image_out = torch.from_numpy(img_np_f32)[None, ...]
            except Exception as e:
                text_out += f"\nUpload error: {e}"

        if image_file and image_out is None:
            try:
                obj = client.get_object(Bucket=bucket, Key=image_file)
                img_data = obj["Body"].read()
                pil_img = Image.open(io_module.BytesIO(img_data))
                if pil_img.mode == "RGBA":
                    pil_img = pil_img.convert("RGB")
                img_np = np.array(pil_img).astype(np.float32) / 255.0
                image_out = torch.from_numpy(img_np)[None, ...]
            except Exception as e:
                text_out += f"Image load error: {e}\n"

        return io.NodeOutput(text_out, image_out if image_out is not None else torch.zeros(1, 1, 1, 3))
