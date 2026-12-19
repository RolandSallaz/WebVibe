// Pure parser for untrusted Go input. Never load, build or execute project packages.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strconv"
	"strings"
)

type Symbol struct {
	Name                         string
	Line, End, Start, Stop, Body int
}
type Finding struct{ Line, Rule int }
type Result struct {
	Symbols []Symbol
	Issues  []Finding
}

func analyze(file, source string) Result {
	fs := token.NewFileSet()
	var r Result
	f, e := parser.ParseFile(fs, file, source, parser.SkipObjectResolution)
	if e != nil {
		r.Issues = append(r.Issues, Finding{1, 11})
		return r
	}
	aliases := map[string]string{}
	for _, imp := range f.Imports {
		p, _ := strconv.Unquote(imp.Path.Value)
		name := p[strings.LastIndex(p, "/")+1:]
		if imp.Name != nil {
			name = imp.Name.Name
		}
		aliases[name] = p
		if p == "os/exec" || p == "plugin" {
			r.Issues = append(r.Issues, Finding{fs.Position(imp.Pos()).Line, 3})
		}
	}
	ast.Inspect(f, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.FuncDecl:
			a, b := fs.Position(x.Pos()), fs.Position(x.End())
			body := b.Offset
			if x.Body != nil {
				body = fs.Position(x.Body.Pos()).Offset
			}
			r.Symbols = append(r.Symbols, Symbol{x.Name.Name, a.Line, b.Line, a.Offset, b.Offset, body})
		case *ast.CallExpr:
			s, ok := x.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			id, _ := s.X.(*ast.Ident)
			pkg := ""
			if id != nil {
				pkg = aliases[id.Name]
			}
			name := s.Sel.Name
			rule := 0
			if (pkg == "net/http" && (name == "Get" || name == "Post" || name == "NewRequest")) || (pkg == "net" && strings.HasPrefix(name, "Dial")) {
				rule = 7
			}
			if pkg == "syscall" && (name == "Exec" || name == "StartProcess") || pkg == "os" && name == "StartProcess" {
				rule = 3
			}
			switch name {
			case "Exec", "Query", "QueryRow", "ExecContext", "QueryContext", "QueryRowContext":
				i := 0
				if strings.HasSuffix(name, "Context") {
					i++
				}
				if len(x.Args) > i {
					ast.Inspect(x.Args[i], func(q ast.Node) bool {
						switch v := q.(type) {
						case *ast.BinaryExpr:
							if v.Op == token.ADD {
								rule = 5
							}
						case *ast.SelectorExpr:
							if v.Sel.Name == "Sprintf" {
								rule = 5
							}
						}
						return true
					})
				}
			case "Handle", "HandleFunc":
				if len(x.Args) > 1 {
					if path, ok := x.Args[0].(*ast.BasicLit); ok && strings.Contains(path.Value, "/api/") {
						h := x.Args[1]
						text := source[fs.Position(h.Pos()).Offset:fs.Position(h.End()).Offset]
						if !strings.HasPrefix(text, "requireAuth(") && !strings.HasPrefix(text, "authenticated(") {
							rule = 6
						}
					}
				}
			}
			if rule != 0 {
				r.Issues = append(r.Issues, Finding{fs.Position(x.Pos()).Line, rule})
			}
		}
		return true
	})
	return r
}
func main() {
	var files map[string]string
	if json.NewDecoder(os.Stdin).Decode(&files) != nil {
		os.Exit(1)
	}
	out := map[string]Result{}
	for f, s := range files {
		out[f] = analyze(f, s)
	}
	json.NewEncoder(os.Stdout).Encode(out)
}
