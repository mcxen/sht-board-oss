package main

import (
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

var (
	spUnzipRe = regexp.MustCompile(`(?i)(?:解压密码|解压碼|解压码|压缩密码|文件密码|unzip\s*password)\s*[:：=]?\s*([^\s,，;；]{1,48})`)
	spCodeRe  = regexp.MustCompile(`(?:提取码|提取碼)\s*[:：]?\s*([A-Za-z0-9]{3,8})`)
	spLoosePw = regexp.MustCompile(`(?im)(?:^|[^\p{L}?&=])(?:密码|密碼|password)\s*[:：]\s*([^\s,，;；]{2,48})`)
)

var spPwSkip = map[string]bool{
	"了": true, "是": true, "为": true, "無": true, "无": true, "没有": true,
	"空": true, "吗": true, "安全": true, "账号": true, "帳號": true,
}

func normalizeSecret(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, "\"'`“”‘’.,。；;）)】]>》")
	s = strings.TrimPrefix(s, "是")
	s = strings.TrimPrefix(s, "为")
	s = strings.TrimSpace(s)
	if s == "" || spPwSkip[s] {
		return ""
	}
	if strings.Contains(s, "安全") || strings.Contains(s, "账号") {
		return ""
	}
	r := []rune(s)
	if len(r) > 40 {
		return ""
	}
	letters := 0
	for _, ch := range r {
		if unicode.IsLetter(ch) || unicode.IsDigit(ch) {
			letters++
		}
	}
	if letters == 0 {
		return ""
	}
	return s
}

func uniqueSecrets(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		s = normalizeSecret(s)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func extractSPUnzipPasswords(text string) []string {
	var found []string
	for _, m := range spUnzipRe.FindAllStringSubmatch(text, -1) {
		if len(m) > 1 {
			found = append(found, m[1])
		}
	}
	if len(found) == 0 {
		for _, m := range spLoosePw.FindAllStringSubmatch(text, -1) {
			if len(m) > 1 {
				found = append(found, m[1])
			}
		}
	}
	return uniqueSecrets(found)
}

func extractSPShareCodes(text string) []string {
	var found []string
	for _, m := range spCodeRe.FindAllStringSubmatch(text, -1) {
		if len(m) > 1 {
			found = append(found, m[1])
		}
	}
	return uniqueSecrets(found)
}

func baiduPwd(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if pwd := strings.TrimSpace(u.Query().Get("pwd")); pwd != "" {
		return pwd
	}
	return ""
}

func attachSPSecrets(posts []Post, links []Link) ([]Post, []Link) {
	var unzip, codes []string
	for _, p := range posts {
		unzip = append(unzip, extractSPUnzipPasswords(p.Text)...)
		codes = append(codes, extractSPShareCodes(p.Text)...)
	}
	unzip = uniqueSecrets(unzip)
	codes = uniqueSecrets(codes)
	pw := ""
	if len(unzip) == 1 {
		pw = unzip[0]
	} else if len(unzip) > 1 {
		pw = strings.Join(unzip, " / ")
	}
	code := ""
	if len(codes) == 1 {
		code = codes[0]
	}
	apply := func(ls []Link) []Link {
		out := make([]Link, len(ls))
		for i, l := range ls {
			l.Password = strings.TrimSpace(l.Password)
			l.Code = strings.TrimSpace(l.Code)
			if l.Code == "" {
				if c := baiduPwd(l.URL); c != "" {
					l.Code = c
				} else if code != "" && l.Type == "pan" {
					l.Code = code
				}
			}
			if l.Password == "" && pw != "" && (l.Type == "pan" || l.Type == "ed2k" || l.Type == "magnet") {
				l.Password = pw
			}
			out[i] = l
		}
		return out
	}
	for i := range posts {
		posts[i].Links = apply(posts[i].Links)
	}
	return posts, apply(links)
}

func formatResourceCopy(links []Link) string {
	var parts []string
	for _, l := range links {
		if l.URL == "" {
			continue
		}
		block := l.URL
		if l.Code != "" && !strings.Contains(strings.ToLower(l.URL), "pwd="+strings.ToLower(l.Code)) {
			block += "\n提取码: " + l.Code
		}
		if l.Password != "" {
			block += "\n解压密码: " + l.Password
		}
		parts = append(parts, block)
	}
	return strings.Join(parts, "\n\n")
}
