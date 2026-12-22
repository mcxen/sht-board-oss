package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	tls_client "github.com/bogdanfinn/tls-client"
)

func TestClashProfile(t *testing.T) {
	for _, content := range []string{
		"proxies: []", "proxies: [{name: DIRECT, type: http}]",
		"proxies: [{name: node, type: http}, {name: node, type: http}]",
		"proxies: [{type: http}]", "proxy-providers: {}",
	} {
		if _, err := parseClashProfile(content); err == nil {
			t.Fatalf("accepted invalid profile %s", content)
		}
	}
	profile, err := parseClashProfile("allow-lan: true\nexternal-controller: ':9999'\nproxies: [{name: test, type: http}]")
	if err != nil {
		t.Fatal(err)
	}
	profile.Selected = "test"
	config, err := (&clashCore{}).config(profile)
	if err != nil || strings.Contains(string(config), "9999") || strings.Contains(string(config), "allow-lan: true") {
		t.Fatal("unexpected listener settings", err)
	}
}

func TestClashAuthentication(t *testing.T) {
	core := &clashCore{token: "test-token"}
	response := httptest.NewRecorder()
	cors(http.HandlerFunc(core.serve)).ServeHTTP(response, httptest.NewRequest("POST", "/api/clash", nil))
	if response.Code != 401 || response.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("unexpected management response %d", response.Code)
	}
}

func localClashNode(t *testing.T, name string) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != "CONNECT" {
			t.Errorf("unexpected method %s", req.Method)
			return
		}
		conn, stream, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		io.WriteString(conn, "HTTP/1.1 200 OK\r\n\r\n")
		for {
			incoming, err := http.ReadRequest(stream.Reader)
			if err != nil {
				return
			}
			incoming.Body.Close()
			fmt.Fprintf(conn, "HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n%s", len(name), name)
		}
	}))
	t.Cleanup(server.Close)
	return fmt.Sprintf("  - {name: %s, type: http, server: 127.0.0.1, port: %d, password: test-only}\n", name, server.Listener.Addr().(*net.TCPAddr).Port)
}

func TestClashRouting(t *testing.T) {
	binary := os.Getenv("SHT_TEST_MIHOMO")
	if binary == "" {
		t.Skip("set SHT_TEST_MIHOMO to run the core integration test")
	}
	dir := t.TempDir()
	core, err := startClash(binary, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if core != nil {
			core.close()
		}
	}()
	original := client
	defer func() { client = original }()
	client, err = newTLSClient(tls_client.NewCookieJar(), 5, false, core.proxyURL)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	send := func(command clashCommand, code int) {
		t.Helper()
		data, _ := json.Marshal(command)
		req := httptest.NewRequest("POST", "/api/clash", strings.NewReader(string(data)))
		req.Header.Set("Authorization", "Bearer "+core.token)
		response := httptest.NewRecorder()
		core.serve(response, req)
		if response.Code != code || strings.Contains(response.Body.String(), "test-only") {
			t.Fatalf("unexpected response %d %s", response.Code, response.Body.String())
		}
	}
	send(clashCommand{Action: "import", Content: "proxies:\n" + localClashNode(t, "one") + localClashNode(t, "two")}, 200)
	if core.profile.Selected != "REJECT" {
		t.Fatal("unexpected automatic route")
	}
	for _, name := range []string{"one", "two"} {
		send(clashCommand{Action: "select", Name: name}, 200)
		body, err := fetchHTML("http://fixture.invalid/test")
		if err != nil || body != name {
			t.Fatalf("expected %s, got %q (%v)", name, body, err)
		}
	}
	send(clashCommand{Action: "select", Name: "absent"}, 400)
	send(clashCommand{Action: "import", Content: "proxies: [{name: bad, type: unknown}]"}, 502)
	if err := core.check("two"); err != nil {
		t.Fatal(err)
	}
	token := core.token
	core.close()
	core, err = startClash(binary, dir)
	if err != nil {
		t.Fatal(err)
	}
	if core.token != token || core.profile.Selected != "two" {
		t.Fatal("profile or token did not persist")
	}
	send(clashCommand{Action: "clear"}, 200)
	if len(core.profile.Proxies) != 0 || core.profile.Selected != "REJECT" {
		t.Fatal("clear did not block egress")
	}
}
