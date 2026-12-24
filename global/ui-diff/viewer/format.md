# review.json

```json
[
  {
    "id": "UI-01",
    "area": "Checkout",
    "type": "fix",
    "title": "Pay is clipped at 320 px",
    "caption": "The actions stack so the full Pay button fits.",
    "confidence": 90,
    "risk": 15,
    "before": "UI-01-before.png",
    "after": "UI-01-after.png"
  }
]
```

Use stable IDs, matched PNGs and `fix` or `polish`. Only `confidence` and `risk` are optional (0–100 integers).
