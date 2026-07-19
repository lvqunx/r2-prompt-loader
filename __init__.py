from comfy_api.latest import ComfyExtension
from .node import R2PromptLoader
from . import server as _server

WEB_DIRECTORY = "./js"

class R2PromptLoaderExtension(ComfyExtension):
    async def get_node_list(self):
        return [R2PromptLoader]

async def comfy_entrypoint():
    return R2PromptLoaderExtension()
