package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"time"

	"go.yaml.in/yaml/v3"
)

const maxClashProfile = 2 << 20

func downloadClashProfile(ctx context.Context, address string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil || req.URL.Scheme != "https" || req.URL.Hostname() == "" || req.URL.User != nil {
		return "", errors.New("请输入有效的 HTTPS 订阅地址")
	}
	req.Header.Set("User-Agent", "clash.meta")
	downloader := http.Client{
		Timeout:   20 * time.Second,
		Transport: &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(next *http.Request, via []*http.Request) error {
			if next.URL.Scheme != "https" || next.URL.User != nil || len(via) >= 4 {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}
	res, err := downloader.Do(req)
	if err != nil {
		return "", errors.New("订阅下载失败，请检查地址或改用本地 YAML")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", errors.New("订阅服务未返回有效配置")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxClashProfile+1))
	if err != nil || len(data) > maxClashProfile {
		return "", errors.New("读取订阅失败或超过 2 MiB")
	}
	return string(data), nil
}

func parseClashProfile(content string) (clashProfile, error) {
	var profile clashProfile
	if len(content) > maxClashProfile || yaml.Unmarshal([]byte(content), &profile) != nil || len(profile.Proxies) == 0 {
		return profile, errors.New("请提供包含非空 proxies 列表的 Clash YAML，最大 2 MiB")
	}
	return profile, profile.validate()
}

type clashCommand struct {
	Action  string `json:"action"`
	Name    string `json:"name"`
	Content string `json:"content"`
	URL     string `json:"url"`
}

func (core *clashCore) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if core == nil {
		writeJSON(w, map[string]any{"enabled": false, "proxy": proxyLabel()}, 200)
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+core.token)) != 1 {
		writeJSON(w, map[string]string{"error": "请输入正确的管理密钥"}, 401)
		return
	}
	var cmd clashCommand
	var next clashProfile
	switch r.Method {
	case "GET":
		cmd.Action = "status"
	case "POST":
		body := json.NewDecoder(http.MaxBytesReader(w, r.Body, 3*maxClashProfile))
		if body.Decode(&cmd) != nil || body.Decode(new(any)) != io.EOF {
			writeJSON(w, map[string]string{"error": "请求无效或过大"}, 400)
			return
		}
		if cmd.Action == "import" {
			var err error
			if cmd.URL != "" {
				cmd.Content, err = downloadClashProfile(r.Context(), cmd.URL)
			}
			if err == nil {
				next, err = parseClashProfile(cmd.Content)
			}
			if err != nil {
				writeJSON(w, map[string]string{"error": err.Error()}, 400)
				return
			}
		}
	default:
		w.WriteHeader(405)
		return
	}

	core.mu.Lock()
	defer core.mu.Unlock()
	var err error
	switch cmd.Action {
	case "status":
		err = core.check(core.profile.Selected)
	case "import":
		next.Selected = core.profile.Selected
		if !slices.Contains(next.names(), next.Selected) {
			next.Selected = "REJECT"
		}
		err = core.save(next, true)
	case "select", "delay":
		if !slices.Contains(core.profile.names(), cmd.Name) {
			writeJSON(w, map[string]string{"error": "节点已失效，请刷新"}, 400)
			return
		}
		if cmd.Action == "delay" {
			core.mu.Unlock()
			var result struct {
				Delay int `json:"delay"`
			}
			path := "/proxies/" + url.PathEscape(cmd.Name) + "/delay?timeout=5000&url=" + url.QueryEscape("https://www.gstatic.com/generate_204")
			err = core.request("GET", path, nil, &result)
			core.mu.Lock()
			if err != nil {
				writeJSON(w, map[string]string{"error": "延迟测试失败或超时"}, 502)
			} else {
				writeJSON(w, result, 200)
			}
			return
		}
		next = core.profile
		next.Selected = cmd.Name
		err = core.save(next, false)
	case "clear":
		err = core.save(clashProfile{Selected: "REJECT"}, true)
	default:
		writeJSON(w, map[string]string{"error": "未知操作"}, 400)
		return
	}
	if err != nil {
		writeJSON(w, map[string]string{"error": err.Error()}, 502)
		return
	}
	writeJSON(w, map[string]any{
		"enabled": true, "selected": core.profile.Selected, "nodes": core.profile.names(),
	}, 200)
}
