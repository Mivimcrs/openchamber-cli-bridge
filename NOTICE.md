# Third-party notices

This project is original code written for the OpenChamber CLI Bridge. Its
architecture and integration patterns were informed by the following
MIT-licensed projects (all checked at plan time):

- [openchamber-antigravity-acp](https://github.com/Cachey4467/openchamber-antigravity-acp) — MIT, Copyright (c) 2026 system1970. Reference for OpenCode V2 provider registration, per-session ACP child management, and AISDK hooks.
- [opencode-vibe-agent](https://github.com/PVLPM/opencode-vibe-agent) — MIT, Copyright (c) 2026 the opencode-vibe-agent authors. Reference for the Effect plugin entry, `LanguageModelV3` stream adapter, prompt/context hooks, and generation routing.
- [magpie-doubao-acp](https://github.com/zheng0625/magpie-doubao-acp) — MIT, Copyright (c) 2026 zheng0625. Reference for the `doubao acp serve` JSON-RPC methods and event shapes.
- [dsh-codebuddy-acp](https://github.com/EVA09/dsh-codebuddy-acp) — MIT, Copyright (c) 2026 EVA09. Planned reference for phase 2 (CodeBuddy).

This plugin drives the official Doubao CLI (`@bytedance/doubao-cli`) and CodeBuddy CLI (`@tencent-ai/codebuddy-code`)
installed on the user's machine. It does not read, copy, store or forward the
CLI's login credentials; account management stays with the official CLI.

## @openchamber/sdk 2.7.3 (included in panel/main.js)

MIT License

Copyright (c) 2025 Bohdan Triapitsyn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
