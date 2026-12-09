/**
 * Web Worker for ML Intent Prediction and Telemetry Processing
 */

self.addEventListener('message', (e: MessageEvent) => {
  const { id, type, currentContextVector, logsToUse } = e.data || {};

  if (type === 'predict_intent') {
    try {
      const logs = Array.isArray(logsToUse) ? logsToUse : [];
      const vector = Array.isArray(currentContextVector) ? currentContextVector : [0.5, 0.5, 0.5];

      // Compute weighted frequency of telemetry action triggers
      const counts: Record<string, number> = {};
      logs.forEach((log: any) => {
        const action = log.actionType || log.event || 'query';
        counts[action] = (counts[action] || 0) + 1;
      });

      // Generate probabilistic intent predictions
      const predictions = [
        {
          intent: 'deep_reasoning',
          confidence: Math.min(0.99, 0.45 + (vector[0] || 0.2) * 0.4 + (counts['deep_think'] || 0) * 0.05),
          description: 'High analytical depth requested; activating System 2 cognitive graph expansion.'
        },
        {
          intent: 'memory_synthesis',
          confidence: Math.min(0.95, 0.35 + (vector[1] || 0.3) * 0.35 + (counts['consolidate'] || 0) * 0.08),
          description: 'Semantic convergence detected across disparate episodic memory nodes.'
        },
        {
          intent: 'creative_exploration',
          confidence: Math.min(0.92, 0.3 + (vector[2] || 0.4) * 0.3 + (counts['brainstorm'] || 0) * 0.07),
          description: 'Stochastic resonance favorable for serendipitous insight generation.'
        }
      ].sort((a, b) => b.confidence - a.confidence);

      self.postMessage({
        id,
        status: 'success',
        data: { predictions }
      });
    } catch (err: any) {
      self.postMessage({
        id,
        status: 'error',
        error: err?.message || 'Intent prediction failed'
      });
    }
  }
});
