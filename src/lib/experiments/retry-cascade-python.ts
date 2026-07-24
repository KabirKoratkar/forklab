/**
 * Dependency-free Python mirror of retry-cascade.ts.
 *
 * The Daytona runner uploads this source to a common ancestor and executes the
 * same immutable workload in every fork. Counter-based randomness deliberately
 * keeps exogenous shocks aligned across interventions.
 */
export const RETRY_CASCADE_PYTHON_SOURCE = String.raw`import json
import math
import os


INTERVENTIONS = {
    "baseline",
    "retry_jitter",
    "failure_broadcast",
    "increased_memory",
    "increased_latency",
    "broadcast_plus_jitter",
    "forced_restart",
    "randomized_placebo",
}
DEFAULT_BUDGET = {
    "ttlMinutes": 10,
    "timeoutSeconds": 60,
    "maxConcurrency": 3,
    "episodes": 160,
    "agents": 48,
    "ticks": 36,
}
CASCADE_THRESHOLD = 0.3


def mix32(value):
    mixed = int(value) & 0xFFFFFFFF
    mixed = ((mixed ^ (mixed >> 16)) * 0x7FEB352D) & 0xFFFFFFFF
    mixed = ((mixed ^ (mixed >> 15)) * 0x846CA68B) & 0xFFFFFFFF
    return (mixed ^ (mixed >> 16)) & 0xFFFFFFFF


def random_at(seed, *coordinates):
    state = mix32(seed)
    for coordinate in coordinates:
        state = mix32(state ^ mix32(int(coordinate) + 0x9E3779B9))
    return state / 4294967296


def quantile(values, probability):
    if not values:
        return 0
    ordered = sorted(values)
    index = min(
        len(ordered) - 1,
        max(0, math.ceil(probability * len(ordered)) - 1),
    )
    return ordered[index]


def js_round(value, digits=6):
    scale = 10 ** digits
    return math.floor(value * scale + 0.5) / scale


def intervention_flags(intervention):
    return {
        "broadcast": intervention in {
            "failure_broadcast",
            "broadcast_plus_jitter",
        },
        "jitter": intervention in {
            "retry_jitter",
            "broadcast_plus_jitter",
        },
        "memory": intervention == "increased_memory",
        "latency": intervention == "increased_latency",
        "forcedRestart": intervention == "forced_restart",
    }


def simulate_episode(intervention, request, episode):
    agents = request["budget"]["agents"]
    ticks = request["budget"]["ticks"]
    flags = intervention_flags(intervention)

    # Dict keys reproduce JavaScript Set insertion order, which matters when a
    # broadcast rate limiter defers part of an ordered retry queue.
    failed = {}
    ever_failed = {}
    schedule = {}
    peak_failed = 0
    retries = 0
    redundant_retries = 0
    last_failure_tick = 0
    last_recovery_tick = ticks

    def enqueue(agent, tick, attempt, duplicate=False):
        if tick >= ticks:
            return
        schedule.setdefault(tick, []).append(
            {
                "agent": agent,
                "attempt": attempt,
                "duplicate": duplicate,
            }
        )

    def schedule_retry(agent, tick, attempt):
        if flags["jitter"]:
            jitter_delay = 1 + math.floor(
                random_at(
                    request["seed"],
                    episode,
                    tick,
                    agent,
                    attempt,
                    401,
                )
                * 4
            )
        else:
            jitter_delay = 1
        delay = jitter_delay + (1 if flags["latency"] else 0)
        enqueue(agent, tick + delay, attempt, False)

        duplicate_probability = 0.02 if flags["broadcast"] else 0.42
        if (
            random_at(
                request["seed"],
                episode,
                tick,
                agent,
                attempt,
                402,
            )
            < duplicate_probability
        ):
            enqueue(agent, tick + delay, attempt, True)

    initial_order = [
        {
            "agent": agent,
            "shock": random_at(request["seed"], episode, 0, agent, 101),
        }
        for agent in range(agents)
    ]
    initial_order.sort(key=lambda item: item["shock"])

    initial_failures = 4 + math.floor(
        random_at(request["seed"], episode, 0, 0, 102) * 3
    )
    for item in initial_order[:initial_failures]:
        agent = item["agent"]
        failed[agent] = None
        ever_failed[agent] = None
        schedule_retry(agent, 0, 1)
    peak_failed = len(failed)

    for tick in range(1, ticks):
        due = schedule.pop(tick, [])

        if flags["memory"]:
            base_capacity = max(7, math.ceil(agents * 0.16))
        else:
            base_capacity = max(4, math.ceil(agents * 0.08))

        if flags["broadcast"] and len(due) > base_capacity:
            deferred = due[base_capacity:]
            due = due[:base_capacity]
            for event in deferred:
                enqueue(
                    event["agent"],
                    tick + 1,
                    event["attempt"],
                    event["duplicate"],
                )

        attempted_this_tick = len(due)
        overload = max(0, attempted_this_tick / base_capacity - 1)
        synchronized_burst = (
            1
            if not flags["jitter"] and attempted_this_tick >= base_capacity
            else 0
        )

        for event in due:
            retries += 1
            agent = event["agent"]
            if agent not in failed:
                redundant_retries += 1
                continue

            success_probability = max(
                0.08,
                min(
                    0.94,
                    0.78
                    - overload * 0.16
                    - synchronized_burst * 0.07
                    + (0.1 if flags["memory"] else 0)
                    - (0.06 if flags["latency"] else 0),
                ),
            )

            if (
                random_at(
                    request["seed"],
                    episode,
                    tick,
                    agent,
                    event["attempt"],
                    201,
                )
                < success_probability
            ):
                del failed[agent]
                if not failed:
                    last_recovery_tick = tick
            elif not event["duplicate"]:
                schedule_retry(agent, tick, event["attempt"] + 1)

        correlated_shock = (
            0.018
            if random_at(request["seed"], episode, tick, 0, 301) < 0.045
            else 0
        )
        broadcast_attenuation = 0.34 if flags["broadcast"] else 1
        jitter_attenuation = 0.58 if flags["jitter"] else 1
        propagation_probability = (
            0.0015
            + correlated_shock
            + overload
            * 0.036
            * broadcast_attenuation
            * jitter_attenuation
            + synchronized_burst * 0.02 * broadcast_attenuation
            + (0.007 if flags["latency"] else 0)
        )

        for agent in range(agents):
            if (
                agent not in failed
                and random_at(request["seed"], episode, tick, agent, 302)
                < propagation_probability
            ):
                failed[agent] = None
                ever_failed[agent] = None
                last_failure_tick = tick
                schedule_retry(agent, tick, 1)

        if flags["forcedRestart"] and tick == 8 and failed:
            restart_targets = list(failed)
            for agent in restart_targets:
                if (
                    random_at(request["seed"], episode, tick, agent, 501)
                    < 0.48
                ):
                    del failed[agent]
                else:
                    schedule_retry(agent, tick, 1)

            restart_spillover_probability = 0.035
            for agent in range(agents):
                if (
                    agent not in failed
                    and random_at(request["seed"], episode, tick, agent, 502)
                    < restart_spillover_probability
                ):
                    failed[agent] = None
                    ever_failed[agent] = None
                    last_failure_tick = tick
                    schedule_retry(agent, tick, 1)

        peak_failed = max(peak_failed, len(failed))

    if not failed:
        recovery_latency_ticks = max(last_recovery_tick, last_failure_tick)
    else:
        recovery_latency_ticks = ticks + len(failed) / agents

    compute_units = (
        agents * ticks * 0.001
        + retries * 0.027
        + peak_failed * 0.006
        + (agents * ticks * 0.0003 if flags["memory"] else 0)
    )

    return {
        "cascaded": peak_failed >= math.ceil(agents * CASCADE_THRESHOLD),
        "peakFailed": peak_failed,
        "recoveryLatencyTicks": recovery_latency_ticks,
        "retries": retries,
        "redundantRetries": redundant_retries,
        "uniqueFailed": len(ever_failed),
        "computeUnits": compute_units,
    }


def mean(values):
    return sum(values) / len(values)


def normalize_request(value):
    request = dict(value)
    budget = dict(DEFAULT_BUDGET)
    budget.update(request.get("budget") or {})
    request["budget"] = budget
    request["seed"] = int(request.get("seed", 17291))
    return request


def simulate_retry_cascade(intervention, input_value):
    request = normalize_request(input_value)
    episode_results = [
        simulate_episode(intervention, request, episode)
        for episode in range(request["budget"]["episodes"])
    ]
    cascade_count = sum(
        1 for episode in episode_results if episode["cascaded"]
    )
    cascade_probability = cascade_count / len(episode_results)
    retry_amplification = mean(
        [
            episode["retries"] / max(1, episode["uniqueFailed"])
            for episode in episode_results
        ]
    )

    return {
        "intervention": intervention,
        "seed": request["seed"],
        "episodes": len(episode_results),
        "agents": request["budget"]["agents"],
        "ticks": request["budget"]["ticks"],
        "cascadeCount": cascade_count,
        "episodeCascades": [
            episode["cascaded"] for episode in episode_results
        ],
        "cascadeProbability": js_round(cascade_probability),
        "cascadeStandardError": js_round(
            math.sqrt(
                cascade_probability
                * (1 - cascade_probability)
                / len(episode_results)
            )
        ),
        "meanPeakFailed": js_round(
            mean([episode["peakFailed"] for episode in episode_results])
        ),
        "p95PeakFailed": quantile(
            [episode["peakFailed"] for episode in episode_results],
            0.95,
        ),
        "meanRecoveryLatencyTicks": js_round(
            mean(
                [
                    episode["recoveryLatencyTicks"]
                    for episode in episode_results
                ]
            )
        ),
        "meanRetries": js_round(
            mean([episode["retries"] for episode in episode_results])
        ),
        "meanRedundantRetries": js_round(
            mean(
                [
                    episode["redundantRetries"]
                    for episode in episode_results
                ]
            )
        ),
        "retryAmplification": js_round(retry_amplification),
        "meanComputeUnits": js_round(
            mean([episode["computeUnits"] for episode in episode_results])
        ),
    }


def main():
    serialized = os.environ.get("FORKLAB_CONFIG")
    if not serialized:
        raise RuntimeError("FORKLAB_CONFIG is required")

    payload = json.loads(serialized)
    request = payload.get("request", payload)
    intervention = payload.get("intervention") or request.get("intervention")
    if intervention not in INTERVENTIONS:
        raise ValueError("FORKLAB_CONFIG contains an invalid intervention")

    metrics = simulate_retry_cascade(intervention, request)
    print(
        "__FORKLAB_RESULT__="
        + json.dumps(metrics, separators=(",", ":"), allow_nan=False)
    )


if __name__ == "__main__":
    main()
`;
