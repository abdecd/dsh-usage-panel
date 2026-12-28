// dsh-usage-panel · host-side structural types for services the plugin uses
// at runtime but whose host-side type packages are not public: the Cordis
// `connection` service (RPC) and the `llm` service (provider directory).
// The structural shapes below reflect the DSH 0.4.0 host runtime.

export interface HostRpcResult<T> {
  ok: boolean
  value?: T
  error?: { code: string; message: string; details: Record<string, unknown> }
}

export interface HostRpcHandle {
  /**
   * DSH 0.4 signature: register one authenticated absolute channel prefix.
   * The handler receives (endpoint, payload, signal, peer); this plugin only
   * needs the first two. Authorization is enforced by Connection/WebServer on
   * the registered route; the old `{ authority: 'loopback' }` argument is gone.
   */
  handle(
    channel: string,
    handler: (
      endpoint: string,
      payload: unknown,
      signal: AbortSignal,
      peer: unknown,
    ) => Promise<HostRpcResult<unknown>>,
  ): () => Promise<void>
}

export interface HostConnection {
  rpc: HostRpcHandle
}

export interface LlmProviderInfoLike {
  id: string
  name: string
}

export interface HostLlm {
  listProviders(): Promise<LlmProviderInfoLike[]> | LlmProviderInfoLike[]
}
