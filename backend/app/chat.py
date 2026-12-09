"""One chat pipeline for both interfaces.

A message typed on the website OR in the ESP32's Serial Monitor goes through
here, so Cyber Buddy is one companion with one conversation:

  1. the message is added to the history and shown to the owner's browsers
  2. the ESP32 shows its "thinking" face, the website a typing indicator
  3. the AI answers (reply + emotion)
  4. the reply goes to the website; reply + emotion go to the ESP32, which shows
     the emotion through its existing setChatEmotion() system
"""

import logging

from .ai import AIClient, AIError
from .hub import Hub

log = logging.getLogger("cyberbuddy.chat")


async def run_chat(hub: Hub, ai: AIClient, message: str, source: str) -> dict:
    """source is "web" or "device". Raises AIError if the AI fails."""
    user_entry = hub.add_history("user", message, source)
    await hub.broadcast({"type": "chat", "entry": user_entry}, owner_only=True)
    await hub.broadcast({"type": "thinking", "on": True, "source": source}, owner_only=True)

    if source == "web":
        # The device already shows "thinking" for its own messages.
        await hub.send_to_device({"type": "thinking", "source": "web"})

    log.info("Chat from %s (%d chars)", source, len(message))

    try:
        result = await ai.ask(message)
    except AIError as error:
        await hub.broadcast({"type": "thinking", "on": False}, owner_only=True)
        await hub.broadcast({"type": "chat_error", "error": str(error), "source": source}, owner_only=True)
        await hub.send_to_device({"type": "chat_error", "error": str(error)})
        raise

    ai_entry = hub.add_history("ai", result.reply, source, result.emotion)
    await hub.broadcast({"type": "thinking", "on": False}, owner_only=True)
    await hub.broadcast({"type": "chat", "entry": ai_entry}, owner_only=True)

    delivered = await hub.send_to_device({
        "type": "chat_result",
        "reply": result.reply,
        "emotion": result.emotion,
        "source": source,
    })

    where = "website" if source == "web" else "Serial Monitor"
    hub.add_activity(f"Chat via {where}: AI answered with {result.emotion.lower()}")
    await hub.broadcast_status()
    log.info("AI replied (%s), delivered to device: %s", result.emotion, delivered)

    return {"user": user_entry, "ai": ai_entry, "delivered_to_device": delivered}
