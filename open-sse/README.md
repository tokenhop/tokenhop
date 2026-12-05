# open-sse

Import the engine's public API from [`index.js`](index.js). It exposes provider
and model metadata, request and response translation, executor lookup, and chat
routing. The entry point initializes proxy-aware `fetch` when it loads. Use it
in server code with the repository's Node version and root dependencies.

```js
import { getProviderModels, parseModel } from "./open-sse/index.js";

const { provider } = parseModel("openai/gpt-5");
const models = getProviderModels(provider);
```
