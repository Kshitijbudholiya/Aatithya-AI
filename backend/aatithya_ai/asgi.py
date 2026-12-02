import os

from django.core.asgi import get_asgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "aatithya_ai.settings")

django_app = get_asgi_application()


async def application(scope, receive, send):
    if scope["type"] != "websocket":
        await django_app(scope, receive, send)
        return
    from core.services import dialer

    if scope["path"] in dialer.websocket_paths():
        await dialer.asgi_websocket(scope, receive, send)
        return
    await receive()
    await send({"type": "websocket.close", "code": 4404})
