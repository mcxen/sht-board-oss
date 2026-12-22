package main

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
)

var (
	host, fid, spHost, imageMirror string
	spBoards                       []spBoard
)

func configureSources() error {
	for key, dest := range map[string]*string{"SHT_URL": &host, "SHT_SP_URL": &spHost, "SHT_IMAGE_MIRROR": &imageMirror} {
		raw := strings.TrimSpace(os.Getenv(key))
		*dest = ""
		if raw == "" {
			continue
		}
		addr, err := url.Parse(raw)
		if err != nil || addr.Hostname() == "" || addr.User != nil || addr.RawQuery != "" || addr.Fragment != "" ||
			(addr.Scheme != "http" && addr.Scheme != "https") {
			return fmt.Errorf("%s 需要不含凭据和查询参数的 HTTP(S) 基础地址", key)
		}
		*dest = strings.TrimRight(addr.String(), "/") + "/"
	}
	fid = strings.TrimSpace(os.Getenv("SHT_FID"))
	if host != "" {
		if id, err := strconv.Atoi(fid); err != nil || id < 1 {
			return fmt.Errorf("请为站点 A 设置正整数 SHT_FID")
		}
	}
	spBoards = nil
	if spHost != "" {
		for _, item := range strings.Split(os.Getenv("SHT_SP_BOARDS"), ",") {
			id, name, _ := strings.Cut(strings.TrimSpace(item), ":")
			if number, err := strconv.Atoi(id); err != nil || number < 1 {
				return fmt.Errorf("请为站点 B 设置 SHT_SP_BOARDS，例如 1:讨论,2:分享")
			}
			if name == "" {
				name = "版块 " + id
			}
			spBoards = append(spBoards, spBoard{FID: id, Name: name})
		}
	}
	return nil
}

func sameOrigin(target *url.URL, base string) bool {
	return base != "" && strings.HasPrefix(base, target.Scheme+"://"+target.Host+"/")
}
