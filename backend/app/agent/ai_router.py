import logging

from google import genai
from google.genai import types
from groq import Groq

from app.config import (
    AI_PRIMARY_PROVIDER,
    GEMINI_API_KEY,
    GEMINI_MODEL,
    GROQ_API_KEY,
    GROQ_MODEL,
)

logger = logging.getLogger(__name__)

_gemini_client = (
    genai.Client(
        api_key=GEMINI_API_KEY,
        http_options=types.HttpOptions(timeout=45000),
    )
    if GEMINI_API_KEY
    else None
)

_groq_client = Groq(api_key=GROQ_API_KEY, timeout=45.0) if GROQ_API_KEY else None


def _call_gemini(system_prompt: str, user_prompt: str) -> str:
    if _gemini_client is None:
        raise RuntimeError("GEMINI_API_KEY is not configured.")

    response = _gemini_client.models.generate_content(
        model=GEMINI_MODEL,
        contents=user_prompt,
        config=types.GenerateContentConfig(
            system_instruction=system_prompt,
            temperature=0.2,
            thinking_config=types.ThinkingConfig(thinking_level="minimal"),
        ),
    )
    text = (response.text or "").strip()
    if not text:
        raise RuntimeError("Gemini returned an empty response.")
    return text


def _call_groq(system_prompt: str, user_prompt: str) -> str:
    if _groq_client is None:
        raise RuntimeError("GROQ_API_KEY is not configured.")

    completion = _groq_client.chat.completions.create(
        model=GROQ_MODEL,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        temperature=0.2,
        max_completion_tokens=1024,
    )
    text = (completion.choices[0].message.content or "").strip()
    if not text:
        raise RuntimeError("Groq returned an empty response.")
    return text


def _provider_order(preferred_provider: str | None) -> list[str]:
    primary = (
        preferred_provider.strip().lower()
        if preferred_provider and preferred_provider.strip().lower() in {"gemini", "groq"}
        else AI_PRIMARY_PROVIDER
    )
    if primary not in {"gemini", "groq"}:
        primary = "gemini"
    secondary = "groq" if primary == "gemini" else "gemini"
    return [primary, secondary]


def generate_chat_response(
    system_prompt: str,
    user_prompt: str,
    preferred_provider: str | None = None,
) -> dict:
    """Route chat completion to Gemini or Groq with automatic secondary failover."""
    order = _provider_order(preferred_provider)
    errors: dict[str, str] = {}

    for index, provider in enumerate(order):
        try:
            if provider == "gemini":
                text = _call_gemini(system_prompt, user_prompt)
            else:
                text = _call_groq(system_prompt, user_prompt)

            return {
                "text": text,
                "provider_used": provider,
                "fallback_used": index > 0,
            }
        except Exception as exc:
            logger.warning("AI provider '%s' failed: %s", provider, exc)
            errors[provider] = str(exc)

    raise RuntimeError(
        f"All AI providers failed: gemini={errors.get('gemini')}; groq={errors.get('groq')}"
    )
