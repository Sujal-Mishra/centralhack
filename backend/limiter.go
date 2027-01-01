package main

import (
	"context"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
)

// limiter counts requests in fixed windows, shared by every copy of the server through Redis.
// If Redis is down it counts in memory instead, so limits never switch off.
type limiter struct {
	cache *redis.Client
	off   bool // there is no Redis here at all
	mu    sync.Mutex
	local map[string]counted
	swept time.Time
	retry atomic.Int64 // while Redis is down, when to try it again
}

// up says whether Redis is worth asking right now.
func (l *limiter) up() bool {
	return l.cache != nil && !l.off && time.Now().UnixMilli() >= l.retry.Load()
}

type counted struct {
	n     int
	until time.Time
}

func newLimiter(c *redis.Client) *limiter {
	return &limiter{cache: c, off: c == nil, local: map[string]counted{}}
}

// mark and marked keep short notes in this copy's own memory.
func (l *limiter) mark(key string, life time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sweep()
	l.local[key] = counted{until: time.Now().Add(life)}
}

func (l *limiter) marked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return time.Now().Before(l.local[key].until)
}

func (l *limiter) markShared(ctx context.Context, key string, life time.Duration) {
	l.mark(key, life)
	if !l.up() {
		return
	}
	short, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	if err := l.cache.Set(short, "limit:"+key, "1", life).Err(); err != nil && ctx.Err() == nil {
		l.retry.Store(time.Now().Add(2 * time.Second).UnixMilli())
	}
}

func (l *limiter) markedShared(ctx context.Context, key string) bool {
	if l.marked(key) {
		return true
	}
	if !l.up() {
		return false
	}
	short, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	n, err := l.cache.Exists(short, "limit:"+key).Result()
	if err != nil {
		if ctx.Err() == nil {
			l.retry.Store(time.Now().Add(2 * time.Second).UnixMilli())
		}
		return false
	}
	if n > 0 {
		l.mark(key, 5*time.Second)
		return true
	}
	return false
}

// sweep forgets what has run out, at most once a minute. The caller holds the lock.
func (l *limiter) sweep() {
	now := time.Now()
	if now.Sub(l.swept) <= time.Minute {
		return
	}
	for k, c := range l.local {
		if now.After(c.until) {
			delete(l.local, k)
		}
	}
	l.swept = now
}

func (l *limiter) allow(ctx context.Context, key string, most int, window time.Duration) bool {
	ok, _ := l.take(ctx, key, most, window)
	return ok
}

// take counts like allow, and also gives a way to take this one back, for limits that count only some outcomes.
func (l *limiter) take(ctx context.Context, key string, most int, window time.Duration) (bool, func()) {
	slot := time.Now().Unix() / int64(window.Seconds())
	key = "limit:" + key + ":" + strconv.FormatInt(slot, 10)
	if l.up() {
		short, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
		defer cancel()
		p := l.cache.TxPipeline()
		n := p.Incr(short, key)
		p.Expire(short, key, window)
		if _, err := p.Exec(short); err == nil {
			return n.Val() <= int64(most), func() {
				late, cancel := context.WithTimeout(context.WithoutCancel(ctx), 250*time.Millisecond)
				defer cancel()
				giveBack.Run(late, l.cache, []string{key}) // if it fails, the try simply stays counted
			}
		}
		if ctx.Err() == nil {
			l.retry.Store(time.Now().Add(2 * time.Second).UnixMilli())
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	// Each count lives for its own window, since some limits last a minute and others an hour.
	l.sweep()
	c := l.local[key]
	c.n, c.until = c.n+1, time.Now().Add(window)
	l.local[key] = c
	return c.n <= most, func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		if c, ok := l.local[key]; ok && c.n > 0 {
			c.n--
			l.local[key] = c
		}
	}
}

// giveBack never makes a count that has already run out, since that one would then never go away.
var giveBack = redis.NewScript(`if redis.call('exists', KEYS[1]) == 1 then return redis.call('decr', KEYS[1]) end return 0`)
