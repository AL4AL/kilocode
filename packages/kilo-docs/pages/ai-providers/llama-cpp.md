---
title: llama.cpp
description: Connect a local llama.cpp server through its OpenAI-compatible API.
---

# llama.cpp

Kilo Code can connect to a model served by [llama.cpp](https://github.com/ggml-org/llama.cpp) through its OpenAI-compatible API. This is useful when you run local models with `llama-server` and want Kilo Code to use them from VS Code.

## Before you connect

Start your llama.cpp server with the OpenAI-compatible endpoints enabled. For example:

```bash
llama-server -m your-model.gguf --host 127.0.0.1 --port 8080
```

The settings form assumes a local server at `http://127.0.0.1:8080/v1`. If your server listens elsewhere, change the server URL in the form.

## Connect llama.cpp in VS Code

1. Open Kilo Code settings and go to **Providers**.
2. In the **Popular providers** list, choose **Add llama.cpp instance**.
3. Keep or change the server URL. The `/v1` suffix is added automatically when missing (a path prefix such as `/prefix` becomes `/prefix/v1`), and the saved configuration always uses the normalized URL. Query strings, fragments, and embedded credentials are not supported — put any token in the API key field instead.
4. Enter an API key if your server requires one. llama.cpp often accepts any value, such as `sk-local`, when authentication is not configured.
5. Fetch the models your server reports, or add models manually (see below).
6. Review each model's display name, context size, maximum output, capabilities, and generation settings.
7. Save the provider. The model selector now lists the models for that server.

The connection is saved as a provider with the OpenAI-compatible package, the server URL, the request timeout, and one entry per model with its limits and options. The API key is stored separately by Kilo Code. Multiple llama.cpp servers are saved side by side as separate instances; see [Multiple instances](#multiple-instances).

## Fetch models automatically

When you enter a server URL (and API key, if your server needs one), the form fetches the server's model list from its `/models` endpoint and lets you pick which models to add. Fetched models are prefilled from the form's defaults. Already-added models are not offered again.

As a best-effort hint, the form also probes the server's `/props` endpoint for the model's context size and tool-calling support, and uses them for newly fetched models. `/props` field names vary between llama.cpp versions, and some servers do not expose it at all — when no usable hint is returned, the form defaults apply and every value stays editable.

You can always add a model manually by choosing **Add model** and entering its model ID exactly as your server reports it. At least one model is required.

## Per-model settings

Each model card has its own:

- **Model ID** and **display name**, as shown in the model selector.
- **Context size** and **maximum output** in tokens.
- **Capabilities**: tool calling, reasoning, and thinking mode.
- **Default generation settings**: temperature, top P, and top K sent with requests to that model.

These values are starting points for Kilo Code: your server and model must actually support the selected context size and options. The instance form's generation and capability values are defaults stamped onto models when they are fetched or added manually; after that, each model card is edited independently.

In the saved configuration, each model also carries a `temperature: true` flag, a `limit` with its context/output sizes, and an `options` object with the generation values and `enable_thinking`. If you edit `kilo.jsonc` by hand and leave some of these out for a model, opening that instance in settings preserves what is there.

## Multiple instances

You can connect several llama.cpp servers at the same time — for example, a large model on a desktop GPU and a small fast model on a laptop. Use **Add llama.cpp instance** once per server and give each instance its own name, server URL, API key, and models.

Each instance gets its own provider ID: the first one is `llama-cpp`, later ones look like `llama-cpp-gpu-box` (suggested from the instance name, and editable while creating). The ID is fixed once the instance is saved. To rename an instance, change its display name instead.

Instances are fully independent:

- **Edit** an instance from its row in **Connected providers** to change its URL, key, timeout, or models. Fetching there only adds models that are not already on that instance.
- **Delete** an instance from its row to remove its configuration and stored API key. Other llama.cpp instances are untouched, and you can add the server again later with **Add llama.cpp instance**.

If the canonical `llama-cpp` instance is disabled in the **Disabled providers** section, the **Add llama.cpp instance** card is hidden as well; remove `llama-cpp` from the disabled list to bring it back.

## Troubleshooting

### Connection fails

Confirm the server is running and reachable at the URL in the form. Remember that the saved URL ends in `/v1` — for a server on port `8080`, that is `http://127.0.0.1:8080/v1`. Increase the request timeout for slower local models.

### The model I want is missing

Choose **Fetch models** again after pointing the form at the right server. If the server does not report the model, or you use a model alias, add it manually with **Add model** and enter the exact model ID your server expects.

### Requests time out or fail mid-generation

Local inference can be slower than hosted APIs, especially with large contexts. Raise the instance timeout, or lower the model's context size and maximum output.

### The model ignores tool calls

Make sure **Enable tool calling** is on for the model and that the model and chat template actually support tools. Some templates report tool support through `/props`, which the form uses as a starting hint for fetched models; you can still change it on the model card.

### Remove the connection

In **Providers**, delete the llama.cpp instance row. This removes that instance's configuration and stored key, so the provider no longer appears as connected. Other llama.cpp instances keep working.
