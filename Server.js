// server.js - Final Version with Multi-Route Logic & Rankings

// 1. Import all our tools
const express = require('express');
const Papa = require('papaparse');
const fs = require('fs');
const path = require('path');
const dijkstra = require('dijkstrajs');

const app = express();
const port = 3000;

// --- DATA LOADING & GRAPH BUILDING ---
console.log("--- Starting Server ---");

let allLocations = [];
let nodeNameMap = {};
let routeInfoMap = {}; // To store full route details
let baseTravelGraph = {}; // The main graph with all routes

try {
    // Load the CSV data from your /data folder
    const nodesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Nodes.csv'), 'utf8');
    let routesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Routes.csv'), 'utf8');
    const destinationsCSV = fs.readFileSync(path.join(__dirname, 'data', 'Destinations.csv'), 'utf8');
    
    // ** ROBUST DATA CLEANING **
    const routesLines = routesCSV.split('\n');
    let headerRowIndex = -1;
    for(let i = 0; i < routesLines.length; i++) {
        if (routesLines[i].trim().startsWith('NodeID,DestinationID,Method')) {
            headerRowIndex = i;
            break;
        }
    }
    if (headerRowIndex !== -1) {
        routesCSV = routesLines.slice(headerRowIndex).join('\n');
    }

    const nodes = Papa.parse(nodesCSV, { header: true, skipEmptyLines: true }).data;
    const routes = Papa.parse(routesCSV, { header: true, skipEmptyLines: true }).data;
    const destinations = Papa.parse(destinationsCSV, { header: true, skipEmptyLines: true }).data;
    
    const locationSet = new Set();
    nodes.forEach(node => {
        if (node.NodeID && node.NodeName) {
            const id = node.NodeID.trim();
            const name = node.NodeName.trim();
            locationSet.add(JSON.stringify({ id, name }));
            nodeNameMap[id] = name;
        }
    });
    destinations.forEach(dest => {
        if (dest.DestinationID && (dest.DesitnationName || dest.DestinationName)) {
            const id = dest.DestinationID.trim();
            const name = (dest.DesitnationName || dest.DestinationName).trim();
            locationSet.add(JSON.stringify({ id, name }));
            if (!nodeNameMap[id]) {
                nodeNameMap[id] = name;
            }
        }
    });
    allLocations = Array.from(locationSet).map(item => JSON.parse(item));
    console.log(`Loaded ${allLocations.length} unique locations.`);

    // 3. Build the Travel Graph
    nodes.forEach(node => {
        if (node.NodeID) baseTravelGraph[node.NodeID.trim()] = {};
    });

    routes.forEach(route => {
        const start = (route.NodeID || route.StartNodeID)?.trim();
        const end = (route.DestinationID || route.EndNodeID)?.trim();
        const weight = parseInt(route.PassiveTime_Secs || 0) + parseInt(route.ActiveTime_Secs || 0);

        if (start && end && typeof baseTravelGraph[start] !== 'undefined' && !isNaN(weight)) {
            baseTravelGraph[start][end] = weight;
            routeInfoMap[`${start}-${end}`] = route;
        }
    });
    console.log("Travel graph built successfully.");

    // 4. Create API Endpoints
    app.get('/api/locations', (req, res) => {
        res.json(allLocations);
    });

    app.get('/api/route', (req, res) => {
        const { startNode, endNode } = req.query;
        let foundPaths = new Map();

        try {
            const pathIds = dijkstra.find_path(baseTravelGraph, startNode, endNode);
            foundPaths.set(JSON.stringify(pathIds), pathIds);
        } catch(e) {/* Fails silently if no path */}

        const primaryPath = foundPaths.values().next().value;
        if (primaryPath && primaryPath.length > 1) {
            for (let i = 0; i < primaryPath.length - 1; i++) {
                let tempGraph = JSON.parse(JSON.stringify(baseTravelGraph));
                const u = primaryPath[i];
                const v = primaryPath[i+1];
                delete tempGraph[u][v];
                try {
                    const altPathIds = dijkstra.find_path(tempGraph, startNode, endNode);
                    foundPaths.set(JSON.stringify(altPathIds), altPathIds);
                } catch(e) {/* Fails silently */}
            }
        }
        
        if (foundPaths.size === 0) {
            return res.status(404).json({ error: `No path could be found from ${startNode} to ${endNode}.` });
        }

        let allPaths = [];
        for (const pathIds of foundPaths.values()) {
            let totalTime = 0;
            let totalCost = 0;
            let totalActiveTime = 0;
            let loadingScreens = 0;
            const methods = new Set();

            for (let j = 0; j < pathIds.length - 1; j++) {
                const u = pathIds[j];
                const v = pathIds[j+1];
                const routeInfo = routeInfoMap[`${u}-${v}`];
                if(routeInfo) {
                    const activeTime = parseInt(routeInfo.ActiveTime_Secs || 0);
                    const passiveTime = parseInt(routeInfo.PassiveTime_Secs || 0);
                    totalActiveTime += activeTime;
                    totalTime += activeTime + passiveTime;
                    totalCost += parseInt(routeInfo.GoldCost || 0);
                    const method = routeInfo.Method.trim();
                    methods.add(method);
                    if (method === 'Static Portal' || method === 'Boat' || method === 'Zeppelin') {
                        loadingScreens++;
                    }
                }
            }
            
            const bestScore = totalTime + (loadingScreens * 30);

            allPaths.push({
                path: pathIds.map(id => nodeNameMap[id] || id),
                totalTime, totalCost, totalActiveTime, loadingScreens, bestScore,
                methods: Array.from(methods)
            });
        }
        
        allPaths.sort((a, b) => a.bestScore - b.bestScore);
        res.json({ routes: allPaths.slice(0, 3) });
    });

} catch (error) {
    console.error("CRITICAL ERROR:", error);
    process.exit(1);
}

// 5. Serve the Frontend
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'g2g-full-app.html'));
});
app.use(express.static(path.join(__dirname)));

app.listen(port, () => {
    console.log(`Gadgetzan2Grimrail server listening at http://localhost:${port}`);
});
