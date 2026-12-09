"""The AI brain: the same OpenRouter integration the firmware's local server uses.

Same provider (OpenRouter), same model (openrouter/free by default), same system
prompt, same JSON {"reply", "emotion"} format and the same 9 emotion names.
"""

import json
import logging
from dataclasses import dataclass

from openai import AsyncOpenAI

from .config import Settings
from .emotions import normalize_emotion

log = logging.getLogger("cyberbuddy.ai")

SYSTEM_PROMPT = """
    You are the AI brain of Cyber Buddy, a friendly robot.

    Reply naturally and conversationally.

    Return ONLY valid JSON in this exact format:
    {
        "reply": "Your response here",
        "emotion": "HAPPY"
    }

    Choose exactly one emotion from:
    NEUTRAL, HAPPY, SAD, ANGRY, CURIOUS,
    SURPRISED, CONFUSED, EXCITED, EMPATHETIC.

    Select the emotion that best matches your response.
    Do not include markdown or anything outside the JSON.
    """


class AIError(Exception):
    """The AI could not produce a usable answer (message is safe to show users)."""


@dataclass
class AIResult:
    reply: str
    emotion: str


def parse_ai_content(content: str | None) -> AIResult:
    """Turns the model's text into a reply + emotion, the same way server/main.py does."""
    if not content:
        raise AIError("The AI returned an empty answer.")

    raw = content.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1].rsplit("```", 1)[0]

    try:
        data = json.loads(raw)
    except json.JSONDecodeError as error:
        raise AIError("The AI answer was not valid JSON.") from error

    if not isinstance(data, dict):
        raise AIError("The AI answer had the wrong format.")

    reply = data.get("reply")
    if not isinstance(reply, str) or not reply.strip():
        raise AIError("The AI answer had no reply text.")

    return AIResult(reply=reply.strip(), emotion=normalize_emotion(data.get("emotion")))


class AIClient:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._client: AsyncOpenAI | None = None

    def _get_client(self) -> AsyncOpenAI:
        if not self.settings.openrouter_api_key:
            raise AIError("The AI is not configured on the server (OPENROUTER_API_KEY missing).")
        if self._client is None:
            # Free models sometimes hang: give up on one attempt after ai_timeout_s
            # and retry ai_max_retries times, so a reply (or an error) always comes back.
            self._client = AsyncOpenAI(
                api_key=self.settings.openrouter_api_key,
                base_url="https://openrouter.ai/api/v1",
                timeout=self.settings.ai_timeout_s,
                max_retries=self.settings.ai_max_retries,
            )
        return self._client

    async def ask(self, message: str) -> AIResult:
        client = self._get_client()
        try:
            result = await client.chat.completions.create(
                model=self.settings.openrouter_model,
                messages=[
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": message},
                ],
            )
        except Exception as error:  # network errors, timeouts, provider errors
            log.warning("AI request failed: %s", type(error).__name__)
            raise AIError("The AI model did not answer in time. Please try again.") from error

        content = result.choices[0].message.content if result.choices else None
        return parse_ai_content(content)
