// Carnatic Music Learning Platform - Performance Load Testing
// K6 Load Testing Script
//
// Runs in CI (Performance Tests job) against the image built for the commit,
// started with FLASK_ENV=testing. It only uses routes the app actually serves:
// the REST health/config endpoints, the SPA shell and the Socket.IO endpoint
// the frontend uses for real-time pitch detection.

import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

// Custom metrics
const connectionErrors = new Counter('connection_errors');
const websocketConnections = new Counter('websocket_connections');
const apiResponseTime = new Trend('api_response_time', true);
// Time from sending an audio chunk to receiving its shruti_detected event
const audioProcessingTime = new Trend('audio_processing_time', true);

// Test configuration: about 4 minutes, up to 20 virtual users
export const options = {
  stages: [
    { duration: '30s', target: 10 }, // Ramp up to 10 users
    { duration: '1m', target: 10 }, // Stay at 10 users
    { duration: '30s', target: 20 }, // Ramp up to 20 users
    { duration: '1m', target: 20 }, // Stay at 20 users
    { duration: '30s', target: 0 }, // Ramp down to 0 users
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'], // 95% of requests under 500ms
    http_req_failed: ['rate<0.01'], // Error rate under 1%
    ws_connecting: ['p(95)<1000'], // WebSocket handshake under 1s
    checks: ['rate>0.99'], // Nearly every check passes
    connection_errors: ['count<10'], // Less than 10 connection errors total
  },
};

const BASE_URL = 'http://localhost:5001';
// Socket.IO over a plain WebSocket (Engine.IO protocol v4)
const SOCKETIO_URL = 'ws://localhost:5001/socket.io/?EIO=4&transport=websocket';

const SAMPLE_RATE = 44100;
const SA_FREQUENCY = 261.63; // Default base Sa used by the server
const CHUNK_SIZE = 4096;

// One chunk of a pure Sa tone, so the server has a note to detect
const saChunk = Array.from({ length: CHUNK_SIZE }, (_, i) =>
  Number((0.5 * Math.sin((2 * Math.PI * SA_FREQUENCY * i) / SAMPLE_RATE)).toFixed(4)),
);

export default function () {
  const testScenario = Math.random();

  if (testScenario < 0.5) {
    // 50% REST API and page load
    testAPIEndpoints();
  } else if (testScenario < 0.8) {
    // 30% real-time pitch detection over Socket.IO
    testSocketIOAudioProcessing();
  } else {
    // 20% browser-like visit
    testMixedWorkflow();
  }

  sleep(1);
}

function testAPIEndpoints() {
  const endpoints = [
    '/api/v1/health',
    '/api/v1/audio/health',
    '/api/v1/audio/config',
    '/api/exercises/sarali/patterns',
    '/',
  ];

  endpoints.forEach((endpoint) => {
    const response = http.get(`${BASE_URL}${endpoint}`, {
      timeout: '10s',
      tags: { endpoint: endpoint },
    });

    apiResponseTime.add(response.timings.duration);

    const success = check(response, {
      [`${endpoint} status is 200`]: (r) => r.status === 200,
      [`${endpoint} response time < 1s`]: (r) => r.timings.duration < 1000,
    });

    if (!success) {
      connectionErrors.add(1);
    }
  });
}

// Socket.IO frames over Engine.IO v4: "0{...}" open, "40" namespace connect,
// "42[event, data]" event, "2"/"3" ping/pong.
function testSocketIOAudioProcessing() {
  let connected = false;
  let detections = 0;
  let sentAt = 0;
  const chunksToSend = 5;
  let chunksSent = 0;

  const response = ws.connect(SOCKETIO_URL, {}, function (socket) {
    websocketConnections.add(1);

    function sendChunk() {
      sentAt = Date.now();
      chunksSent += 1;
      socket.send(`42${JSON.stringify(['audio_chunk', { audio_data: saChunk, sample_rate: SAMPLE_RATE }])}`);
    }

    socket.on('message', (msg) => {
      if (msg.startsWith('0')) {
        socket.send('40'); // join the default namespace
      } else if (msg === '2') {
        socket.send('3'); // answer server ping
      } else if (msg.startsWith('42')) {
        let event;
        try {
          event = JSON.parse(msg.slice(2));
        } catch (e) {
          connectionErrors.add(1);
          return;
        }
        const [name] = event;
        if (name === 'connected') {
          connected = true;
          sendChunk();
        } else if (name === 'shruti_detected') {
          detections += 1;
          audioProcessingTime.add(Date.now() - sentAt);
          if (chunksSent < chunksToSend) {
            sendChunk();
          } else {
            socket.close();
          }
        } else if (name === 'error') {
          connectionErrors.add(1);
          socket.close();
        }
      }
    });

    socket.on('error', () => {
      connectionErrors.add(1);
    });

    // Never hold a connection longer than 10 seconds
    socket.setTimeout(() => {
      socket.close();
    }, 10000);
  });

  check(response, {
    'WebSocket handshake succeeded': (r) => r && r.status === 101,
  });
  check(null, {
    'Socket.IO connected event received': () => connected,
    'every audio chunk got a shruti_detected reply': () => detections === chunksToSend,
  });
}

function testMixedWorkflow() {
  // Simulate a browser landing on the app

  // 1. Load main page (the React SPA shell)
  let response = http.get(`${BASE_URL}/`);
  check(response, {
    'Main page loads': (r) => r.status === 200,
    'Main page has title': (r) => r.body.includes('Carnatic Music'),
  });

  sleep(1);

  // 2. Check API health
  response = http.get(`${BASE_URL}/api/v1/health`);
  check(response, {
    'Health check successful': (r) => r.status === 200,
    'Health response valid': (r) => {
      try {
        return JSON.parse(r.body).status === 'healthy';
      } catch (e) {
        return false;
      }
    },
  });

  sleep(0.5);

  // 3. Load what the practice screen fetches
  response = http.get(`${BASE_URL}/api/audio/config`);
  check(response, {
    'Audio config loads': (r) => r.status === 200,
  });

  response = http.get(`${BASE_URL}/api/practice/settings`);
  check(response, {
    'Practice settings load': (r) => r.status === 200,
  });
}

// Setup function run once at the beginning
export function setup() {
  console.log('🚀 Starting Carnatic Music Learning Platform Load Test');

  // Verify the application is running
  const response = http.get(`${BASE_URL}/api/v1/health`);
  if (response.status !== 200) {
    throw new Error(`Application not ready. Health check failed with status: ${response.status}`);
  }

  console.log('✅ Application health check passed, starting load test...');
  return { baseUrl: BASE_URL };
}

// Teardown function run once at the end
export function teardown(data) {
  console.log('🏁 Load test completed');
  console.log(`📊 Base URL tested: ${data.baseUrl}`);
}

export function handleSummary(data) {
  return {
    stdout: textSummary(data, { indent: ' ' }),
    'performance-summary.json': JSON.stringify(data, null, 2),
    'performance-summary.html': htmlReport(data),
  };
}

function metricValue(data, name, stat) {
  const metric = data.metrics[name];
  return metric && metric.values[stat] !== undefined ? metric.values[stat] : 0;
}

function textSummary(data, options = {}) {
  const indent = options.indent || '';

  let summary = '\n' + indent + '📈 Carnatic Music Learning Platform - Performance Test Summary\n';
  summary += indent + '================================================================\n\n';

  summary += indent + `🕒 Test Duration: ${Math.round(data.state.testRunDurationMs / 1000)}s\n`;
  summary += indent + `👥 Max VUs: ${metricValue(data, 'vus_max', 'max')}\n`;
  summary += indent + `🔄 Iterations: ${metricValue(data, 'iterations', 'count')}\n\n`;

  summary += indent + '🌐 HTTP Performance:\n';
  summary += indent + `   • Request Duration (avg): ${Math.round(metricValue(data, 'http_req_duration', 'avg'))}ms\n`;
  summary += indent + `   • Request Duration (p95): ${Math.round(metricValue(data, 'http_req_duration', 'p(95)'))}ms\n`;
  summary += indent + `   • Request Rate: ${Math.round(metricValue(data, 'http_reqs', 'rate'))}/s\n`;
  summary += indent + `   • Failed Requests: ${(metricValue(data, 'http_req_failed', 'rate') * 100).toFixed(2)}%\n\n`;

  summary += indent + '🔗 Socket.IO Performance:\n';
  summary += indent + `   • Connections: ${metricValue(data, 'websocket_connections', 'count')}\n`;
  summary += indent + `   • Handshake (p95): ${Math.round(metricValue(data, 'ws_connecting', 'p(95)'))}ms\n`;
  summary += indent + `   • Audio Processing (avg): ${Math.round(metricValue(data, 'audio_processing_time', 'avg'))}ms\n`;
  summary += indent + `   • Audio Processing (p95): ${Math.round(metricValue(data, 'audio_processing_time', 'p(95)'))}ms\n\n`;

  summary += indent + `✅ Checks passed: ${(metricValue(data, 'checks', 'rate') * 100).toFixed(2)}%\n`;
  summary += indent + `❌ Connection Errors: ${metricValue(data, 'connection_errors', 'count')}\n`;

  const failed = Object.entries(data.metrics)
    .filter(([, m]) => m.thresholds && Object.values(m.thresholds).some((t) => !t.ok))
    .map(([name]) => name);
  summary += indent + (failed.length ? `🚨 Thresholds crossed: ${failed.join(', ')}\n` : '🎯 All thresholds met\n');

  return summary;
}

function htmlReport(data) {
  const failedRate = metricValue(data, 'http_req_failed', 'rate');
  return `<!DOCTYPE html>
<html>
<head>
    <title>Carnatic Music Platform - Performance Test Report</title>
    <style>
        body { font-family: Arial, sans-serif; margin: 40px; }
        .header { background: #f0f8ff; padding: 20px; border-radius: 8px; }
        .metric { margin: 10px 0; padding: 10px; background: #f9f9f9; border-radius: 4px; }
        .pass { color: green; }
        .fail { color: red; }
    </style>
</head>
<body>
    <div class="header">
        <h1>🎵 Carnatic Music Learning Platform</h1>
        <h2>Performance Test Report</h2>
        <p>Generated: ${new Date().toISOString()}</p>
    </div>

    <div class="metric">
        <h3>📊 Test Summary</h3>
        <p>Duration: ${Math.round(data.state.testRunDurationMs / 1000)}s</p>
        <p>Max VUs: ${metricValue(data, 'vus_max', 'max')}</p>
        <p>Iterations: ${metricValue(data, 'iterations', 'count')}</p>
    </div>

    <div class="metric">
        <h3>🌐 HTTP Performance</h3>
        <p>Average Response Time: ${Math.round(metricValue(data, 'http_req_duration', 'avg'))}ms</p>
        <p>95th Percentile: ${Math.round(metricValue(data, 'http_req_duration', 'p(95)'))}ms</p>
        <p>Request Rate: ${Math.round(metricValue(data, 'http_reqs', 'rate'))}/s</p>
        <p class="${failedRate > 0.01 ? 'fail' : 'pass'}">Failed Requests: ${(failedRate * 100).toFixed(2)}%</p>
    </div>

    <div class="metric">
        <h3>🔗 Socket.IO Performance</h3>
        <p>Total Connections: ${metricValue(data, 'websocket_connections', 'count')}</p>
        <p>Audio Processing (avg): ${Math.round(metricValue(data, 'audio_processing_time', 'avg'))}ms</p>
        <p>Audio Processing (p95): ${Math.round(metricValue(data, 'audio_processing_time', 'p(95)'))}ms</p>
    </div>
</body>
</html>`;
}
