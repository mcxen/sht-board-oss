package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	tls_client "github.com/bogdanfinn/tls-client"
	"go.yaml.in/yaml/v3"
)

const clashGroup = "SHT-BOARD"

type clashProfile struct {
	Proxies  []map[string]any `json:"proxies" yaml:"proxies"`
	Selected string           `json:"selected" yaml:"-"`
}

func (profile clashProfile) names() []string {
	names := []string{"REJECT", "DIRECT"}
	for _, proxy := range profile.Proxies {
		names = append(names, proxy["name"].(string))
	}
	return names
}

func (profile clashProfile) validate() error {
	seen := map[string]bool{clashGroup: true, "DIRECT": true, "REJECT": true, "GLOBAL": true, "PASS": true, "COMPATIBLE": true}
	for index, proxy := range profile.Proxies {
		name, _ := proxy["name"].(string)
		kind, _ := proxy["type"].(string)
		if strings.TrimSpace(name) == "" || seen[name] || kind == "" {
			return fmt.Errorf("第 %d 个节点缺少名称、类型或名称重复", index+1)
		}
		seen[name] = true
	}
	return nil
}

type clashCore struct {
	startSync  func()
	mu         sync.Mutex
	profile    clashProfile
	path       string
	token      string
	proxyURL   string
	port       int
	controller *http.Client
	cmd        *exec.Cmd
	done       chan struct{}
}

func clashToken(dir string) (string, error) {
	if token := strings.TrimSpace(os.Getenv("SHT_CLASH_TOKEN")); token != "" {
		return token, nil
	}
	path := filepath.Join(dir, "admin-token")
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		token := rand.Text()
		return token, os.WriteFile(path, []byte(token+"\n"), 0600)
	}
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(data))
	if token == "" {
		return "", errors.New("Clash 管理密钥为空")
	}
	return token, nil
}

func startClash(binary, dir string) (*clashCore, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	token, err := clashToken(dir)
	if err != nil {
		return nil, err
	}
	core := &clashCore{
		token: token, path: filepath.Join(dir, "profile.json"), done: make(chan struct{}),
		profile: clashProfile{Selected: "REJECT"},
	}
	if data, err := os.ReadFile(core.path); err == nil {
		if json.Unmarshal(data, &core.profile) != nil || core.profile.validate() != nil ||
			!slices.Contains(core.profile.names(), core.profile.Selected) {
			return nil, errors.New("Clash profile.json 无效，已停止启动")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	core.port = listener.Addr().(*net.TCPAddr).Port
	core.proxyURL = "http://" + listener.Addr().String()
	listener.Close()
	home, err := os.MkdirTemp("", "sht-")
	if err != nil {
		return nil, err
	}
	socket := filepath.Join(home, "ctl")
	core.controller = &http.Client{
		Timeout: 8 * time.Second,
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}},
	}
	core.cmd = exec.Command(binary, "-d", home, "-ext-ctl-unix", socket)
	config, err := core.config(core.profile)
	if err == nil {
		err = os.WriteFile(filepath.Join(home, "config.yaml"), config, 0600)
	}
	if err == nil {
		err = core.cmd.Start()
	}
	if err != nil {
		os.RemoveAll(home)
		return nil, err
	}
	go func() {
		core.cmd.Wait()
		os.RemoveAll(home)
		close(core.done)
	}()
	deadline := time.After(12 * time.Second)
	for {
		if core.check(core.profile.Selected) == nil {
			conn, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
			if err == nil {
				conn.Close()
				return core, nil
			}
		}
		select {
		case <-core.done:
			return nil, errors.New("Mihomo 启动失败，请检查版本及节点配置")
		case <-deadline:
			core.close()
			return nil, errors.New("Mihomo 代理或控制接口启动超时")
		case <-time.After(80 * time.Millisecond):
		}
	}
}

func (core *clashCore) close() {
	core.controller.CloseIdleConnections()
	core.cmd.Process.Signal(os.Interrupt)
	select {
	case <-core.done:
	case <-time.After(2 * time.Second):
		core.cmd.Process.Kill()
		<-core.done
	}
}

func (core *clashCore) config(profile clashProfile) ([]byte, error) {
	names := profile.names()
	selected := slices.Index(names, profile.Selected)
	if selected < 0 {
		return nil, errors.New("所选节点不存在")
	}
	names[0], names[selected] = names[selected], names[0]
	return yaml.Marshal(map[string]any{
		"port": core.port, "allow-lan": false, "mode": "rule", "log-level": "silent",
		"profile":      map[string]bool{"store-selected": false},
		"proxies":      profile.Proxies,
		"proxy-groups": []any{map[string]any{"name": clashGroup, "type": "select", "proxies": names}},
		"rules":        []string{"MATCH," + clashGroup},
	})
}

func (core *clashCore) request(method, path string, input, output any) error {
	var body bytes.Buffer
	if input != nil {
		if err := json.NewEncoder(&body).Encode(input); err != nil {
			return err
		}
	}
	req, err := http.NewRequest(method, "http://mihomo"+path, &body)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := core.controller.Do(req)
	if err != nil {
		return errors.New("Mihomo 控制接口不可用")
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return fmt.Errorf("Mihomo 未接受请求（HTTP %d），请检查节点协议和字段", res.StatusCode)
	}
	if output != nil {
		return json.NewDecoder(res.Body).Decode(output)
	}
	return nil
}

func (core *clashCore) check(selected string) error {
	var group struct{ Now string }
	if err := core.request("GET", "/proxies/"+clashGroup, nil, &group); err != nil {
		return err
	}
	if group.Now != selected {
		return errors.New("Mihomo 当前节点与保存的选择不一致")
	}
	return nil
}

func (core *clashCore) apply(profile clashProfile, reload bool) error {
	if reload {
		config, err := core.config(profile)
		if err != nil {
			return err
		}
		if err := core.request("PUT", "/configs", map[string]string{"payload": string(config)}, nil); err != nil {
			return err
		}
	} else if err := core.request("PUT", "/proxies/"+clashGroup, map[string]string{"name": profile.Selected}, nil); err != nil {
		return err
	}
	return core.check(profile.Selected)
}

func (core *clashCore) save(next clashProfile, reload bool) error {
	file, err := os.CreateTemp(filepath.Dir(core.path), ".profile-*")
	if err != nil {
		return errors.New("无法写入 Clash 数据目录")
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(next)
	if closeErr := file.Close(); err != nil || closeErr != nil {
		return errors.New("无法保存节点配置")
	}
	if err = core.apply(next, reload); err == nil {
		err = os.Rename(file.Name(), core.path)
	}
	if err != nil {
		if core.apply(core.profile, reload) != nil {
			return errors.New("配置未保存且回滚失败，请重启看板")
		}
		return err
	}
	core.profile = next
	for _, transport := range []tls_client.HttpClient{client, imgClient, spClient, spImgClient} {
		if transport != nil {
			transport.Close()
		}
	}
	if next.Selected != "REJECT" && core.startSync != nil {
		core.startSync()
		core.startSync = nil
	}
	return nil
}
