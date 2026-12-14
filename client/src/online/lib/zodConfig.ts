import { z } from 'zod';

/**
 * Zod 4 probes for `new Function` support to speed up object parsing. Our CSP
 * (script-src 'self', no 'unsafe-eval') blocks that, and every probe would log
 * a CSP violation. Payloads here are tiny, so run without the JIT.
 */
z.config({ jitless: true });
