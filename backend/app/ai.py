"""The AI brain: the same OpenRouter integration the firmware's local server uses.

Same provider (OpenRouter) and model (openrouter/free by default). The system
prompt depends on the active personality (personalities.py): NORMAL answers with
{"reply", "emotion"} and the 9 emotion names, the character modes with {"reply"}.
"""

import json
import logging
from dataclasses import dataclass

from openai import AsyncOpenAI

from .config import Settings
from .emotions import normalize_emotion
from .personalities import DEFAULT_PERSONALITY, PERSONALITIES

log = logging.getLogger("cyberbuddy.ai")

# The prompt the firmware's local server also uses (kept here for reference and tests).
SYSTEM_PROMPT = PERSONALITIES[DEFAULT_PERSONALITY].prompt


class AIError(Exception):
    """The AI could not produce a usable answer (message is safe to show users)."""


@dataclass
class AIResult:
    reply: str
    emotion: str


def _load_json(raw: str):
    """Parses JSON, also when the model wrapped it in a sentence ("Sure! {...}")."""
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        first, last = raw.find("{"), raw.rfind("}")
        if 0 <= first < last:
            return json.loads(raw[first:last + 1])     # may raise JSONDecodeError
        raise


def parse_ai_content(content: str | None, allow_plain_text: bool = False) -> AIResult:
    """Turns the model's text into a reply + emotion, the same way server/main.py does.

    allow_plain_text: character modes stay in role and sometimes forget the JSON;
    then the whole answer is the reply (they don't use emotions anyway).
    """
    if not content:
        raise AIError("The AI returned an empty answer.")

    raw = content.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[1].rsplit("```", 1)[0]

    try:
        data = _load_json(raw)
    except json.JSONDecodeError as error:
        if allow_plain_text and raw and "{" not in raw:
            return AIResult(reply=raw[:1000], emotion="NEUTRAL")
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

    async def ask(self, message: str, personality: str = DEFAULT_PERSONALITY,
                  context: list[dict] | None = None) -> AIResult:
        """context: earlier history entries of the same personality, oldest first."""
        client = self._get_client()
        persona = PERSONALITIES.get(personality, PERSONALITIES[DEFAULT_PERSONALITY])

        messages = [{"role": "system", "content": persona.prompt}]
        for entry in context or []:
            if entry.get("role") == "user":
                messages.append({"role": "user", "content": entry["text"]})
            else:
                # Shown in the same JSON shape we ask for, so the model keeps the format.
                messages.append({"role": "assistant", "content": json.dumps({"reply": entry["text"]})})
        messages.append({"role": "user", "content": message})

        try:
            result = await client.chat.completions.create(
                model=self.settings.openrouter_model,
                messages=messages,
            )
        except Exception as error:  # network errors, timeouts, provider errors
            log.warning("AI request failed: %s", type(error).__name__)
            raise AIError("The AI model did not answer in time. Please try again.") from error

        content = result.choices[0].message.content if result.choices else None
        parsed = parse_ai_content(content, allow_plain_text=not persona.uses_emotions)
        if not persona.uses_emotions:
            parsed.emotion = "NEUTRAL"      # the character's own face replaces emotions
        return parsed
