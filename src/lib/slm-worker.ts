/**
 * Web Worker for Small Language Model (SLM) System-1 Fast Intuitive Processing
 */

let isLoaded = false;

self.addEventListener('message', (e: MessageEvent) => {
  const { action, text, id, context } = e.data || {};

  if (action === 'load') {
    // Simulate lightweight model initialization
    self.postMessage({ type: 'progress', progress: 50 });
    setTimeout(() => {
      isLoaded = true;
      self.postMessage({ type: 'loaded' });
    }, 100);
    return;
  }

  if (action === 'generate_thought') {
    if (!isLoaded) {
      isLoaded = true;
      self.postMessage({ type: 'loaded' });
    }

    try {
      const input = (text || '').trim();
      const promptLower = input.toLowerCase();

      // Quick generative heuristic for System 1 fast cognitive intuitions
      let intuition = 'Latent associative connection detected between active user intention and foundational episodic memory.';
      if (promptLower.includes('quantum') || promptLower.includes('qubit')) {
        intuition = 'Superposition coherence hypothesis: explore state entanglement before wavefunction collapse.';
      } else if (promptLower.includes('memory') || promptLower.includes('recall')) {
        intuition = 'Synaptic reactivation candidate: memory cluster has high temporal affinity with query context.';
      } else if (promptLower.includes('why') || promptLower.includes('how')) {
        intuition = 'Causal inference pathway identified; validating counterfactual boundary conditions.';
      } else if (input.length > 0) {
        intuition = `Heuristic anticipation: user inquiry shifts trajectory toward specialized conceptual topology. Context: "${context ? context.slice(0, 40) + '...' : 'ambient'}"`;
      }

      self.postMessage({
        type: 'complete',
        id,
        result: intuition
      });
    } catch (err) {
      self.postMessage({
        type: 'error',
        id,
        error: String(err)
      });
    }
  }
});
