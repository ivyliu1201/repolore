// Keep the established Playwright command; scenarios are organized by responsibility.
import { test } from './runtime.mjs';
import { resetConversation } from './helpers.mjs';
import './cases/project.mjs';
import './cases/explanations.mjs';
import './cases/graph.mjs';
import './cases/chat.mjs';
import './cases/source.mjs';
import './cases/models.mjs';
import './cases/layout.mjs';
import './cases/round2.mjs';
import './cases/first-use.mjs';
import './cases/precision.mjs';
import './cases/pm-graph.mjs';
import './cases/pm-reading.mjs';
import './cases/pm-answer.mjs';
import './cases/mac-workspace.mjs';
import './cases/pm-focus.mjs';
import './cases/performance.mjs';
import './cases/product-reading.mjs';

test.beforeEach(resetConversation);
